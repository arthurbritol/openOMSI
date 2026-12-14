# Empresas: especificação técnica (rascunho)

Estado: **fases 1 e 2 implementadas** (empresa local e convite) em `crates/omsi-company`, `crates/omsi-launcher-core/src/company_net.rs`, `services/companies` e `launcher/ui/js/pages/companies.js`; as fases 3 e 4 são proposta.

Como a fase 2 ficou, e o que mudou em relação ao desenho abaixo:

- **HTTP com consulta periódica, não WebSocket.** O dono responde a três requisições JSON (`/hello`, `/join`, `/poll`) por um socket local atrás do túnel; quem pede entrada consulta `/poll` a cada 3 s até o dono responder (`join.rs`, `http.rs`).
- **O dono se prova pelo código, não pelo serviço.** Quem tem o código sabe o código; o serviço só conhece o *hash*. No `/hello` o anfitrião manda uma prova que depende do código e assina com a chave do dono; sem isso o launcher de quem entra não diz uma palavra do jogador. Por isso o serviço **não** devolve a chave pública (o desenho abaixo devolvia).
- **O serviço verifica a assinatura a cada batida** (o registro e a batida são a mesma chamada, `register.v1`); não há `token`. Um código fica com a primeira chave que o registrou enquanto a entrada vive.
- **O id da empresa continua sendo o id aleatório da fase 1**; a identidade é a chave pública do dono, que vai assinada na empresa (`owner`). Quando a empresa nunca foi aberta não tem chave nem assinatura.
- **A chave do dono e o código ficam em `companies.json`** (`secrets`), nunca no que a tela recebe nem no arquivo exportado. O arquivo exportado não leva membros, dono nem assinatura: importar cria uma empresa nova.
- **Revogação**: a empresa tem `revision`; tirar um membro assina uma revisão nova. Os membros só sabem disso quando pedem de novo com o código (fase 4 sincroniza pela sessão).
- **Criptografia**: Ed25519 por `ed25519-dalek` (já na árvore por `oop-format`), com o mesmo enquadramento por finalidade do `omsi-net::hostkey`, mas sem reaproveitá-lo (ele amarra a chave a um id de sessão).
 Escolha de arquitetura: **opção B** (código fixo + serviço mínimo de endereço).

## 1. Objetivo

O jogador cria uma **empresa** no menu do launcher. A empresa fica salva localmente, tem um **código de convite fixo** criado junto com ela, e outras pessoas entram digitando esse código. O convite **não tem relação com o multiplayer**: continua sendo preciso alguém abrir uma sessão (código `OMSI-...` ou servidor dedicado) para jogar junto. A empresa só diz quem é quem e quais regras valem.

A empresa define, por membro: linha/viagem, escala de horário, ônibus, skin e numeração de frota.

### Fora do escopo da primeira versão

- Ranking global entre empresas.
- Editar a empresa com o dono offline (só o dono assina mudanças).
- Dinheiro, economia, contratos.
- Sincronização em tempo real da empresa durante o jogo.

## 2. Princípios

1. **O dono é a única fonte da verdade.** Tudo o que importa é assinado por ele.
2. **Sem banco central.** O serviço novo só resolve "código → endereço atual do dono". Não guarda membros, escalas nem nomes de jogadores.
3. **Funciona offline depois da entrada.** Quem já é membro usa a empresa sem o dono online.
4. **O que for assinado é verificado por quem usa**, nunca confiado pelo que o cliente diz ser.

## 3. Modelo de dados

Tudo em JSON, versionado (`schema`), guardado na pasta de dados do launcher (a mesma de `crate::data_dir()` em `omsi-launcher-core`), em `companies/<id>/`.

### 3.1 Empresa (`company.json`, assinada pelo dono)

```text
Company {
  schema: 1
  id: u64                 // derivado da chave pública do dono, como HostKey::session
  name: string            // até 48 caracteres, sem caracteres ocultos
  logo: bytes?            // PNG até 16 KB, 64x64 (mesmos limites do ícone da lista de servidores)
  revision: u64           // sobe a cada mudança assinada
  fleet: [FleetEntry]
  routes: [RouteRule]
  roster: [Member]        // não contém dados pessoais além do nome de exibição
  invite: { code, mode }  // mode: "approve" | "open"
  signature: bytes        // Ed25519 do dono sobre o conteúdo canônico
}

Member {
  member_id: u64          // derivado da chave pública do membro
  display_name: string
  role: "owner" | "driver"      // "manager" fica para depois (ver seção 10)
  joined_at: timestamp
  assignment: Assignment?
}

Assignment {
  line, tour, trip?       // mesmos campos que o comando `duty` do servidor usa
  shifts: [Shift]         // dia da semana + início/fim no horário do jogo
  vehicle: FleetRef
  number: string?         // número de frota, quando o ônibus aceita
}

FleetEntry {
  bus: string             // pasta ou arquivo .bus, no formato da lista "Buses of this session"
  paints: [string]        // nomes de paint_schemes permitidos
  numbers: [string]?      // faixa ou lista de números reservados
}
```

### 3.2 Certificado de membro (`membership.json`, assinado pelo dono)

```text
Membership {
  company_id, company_name
  member_id, member_pubkey
  role
  issued_at, expires_at?   // sem expiração por padrão
  revision_min: u64        // menor revisão da empresa que este certificado aceita
  signature                // do dono, sobre os campos acima
}
```

O membro guarda o certificado e a **última revisão assinada** da empresa que recebeu.

### 3.3 Chaves

- **Dono:** par Ed25519 por empresa, criado ao criar a empresa. Reaproveitar `HostKey` (`crates/omsi-net/src/hostkey.rs`): ele já assina com um *purpose* separado (`sign(purpose, msg)`), então usar purposes novos como `"company.v1"`, `"membership.v1"` e `"invite.v1"` evita que uma assinatura de sessão sirva como assinatura de empresa.
- **Membro:** par Ed25519 por instalação, criado na primeira vez que usa empresas. A chave pública vai no pedido de entrada.
- A chave privada do dono é **o ativo mais importante**. Ver seção 9 (backup).

## 4. O código de convite

- Formato próprio, **diferente do `OMSI-...`**: `EMP-XXXX-XXXX-XXXX-XXXX`, com o mesmo alfabeto sem caracteres parecidos do código de sessão, para poder ser lido em voz alta.
- Criado **junto com a empresa**, uma vez. Vem de aleatoriedade segura, não da chave do dono: assim o dono pode trocá-lo sem trocar de identidade.
- Mostrar só o código. O endereço do dono nunca está dentro dele.
- O serviço guarda apenas `SHA-256(código)`, nunca o código em si, para que um vazamento do serviço não revele convites.
- O dono pode **gerar outro código** (invalida o anterior) e escolher o modo:
  - `approve` (padrão): toda entrada espera aprovação do dono.
  - `open`: entra quem tiver o código.

## 5. Serviço de endereço (novo)

Um Cloudflare Worker com um Durable Object, no mesmo formato de `services/serverlist` e `services/presence`. Pasta nova: `services/companies/`, domínio sugerido `companies.openomsi.org`.

### 5.1 API

```text
POST /v1/register   {code_hash, company_id, pubkey, address, proof}   -> {token, ttl, interval}
POST /v1/heartbeat  {code_hash, token, address}                        -> 204
POST /v1/unlist     {code_hash, token}                                 -> 204
POST /v1/rotate     {old_hash, new_hash, token}                        -> {token}
GET  /v1/resolve/<code_hash>                                           -> {address, pubkey}  | 404
```

- `address` é o túnel do dono (`https://<palavras>.trycloudflare.com`), como o servidor já usa (`tunnel = 1`).
- `proof` é uma assinatura do dono sobre `(code_hash, address, timestamp)`, com purpose `"company.register.v1"`. O serviço confere com `pubkey`, então ninguém registra um código em nome de outra empresa.
- `resolve` devolve também `pubkey`: o launcher de quem entra confere que o endereço respondeu com a mesma chave. Um endereço trocado pelo serviço não consegue passar por dono.

### 5.2 Regras de honestidade (seguem o que a lista de servidores já faz)

- Uma entrada some **3 minutos** depois do último heartbeat; heartbeats mais rápidos que 10 s são recusados.
- Atualizar exige o token do registro, guardado só como SHA-256.
- Limites por origem: 8 registros por hora, 3 empresas por endereço de origem, corpos de até 8 KB, nome de até 48 caracteres. O serviço **não guarda o nome da empresa**: ele só vê o hash do código e o endereço.
- `resolve` limitado por origem (por exemplo 30 por minuto) e sempre com a mesma resposta lenta para código inexistente, para não permitir adivinhar códigos.
- Endereços de redes privadas são recusados, e o serviço só busca hosts https de túnel.
- Privacidade: nada sobre jogadores é recebido ou guardado.

### 5.3 Custo

Mesma ordem de grandeza do serviço de presença: um heartbeat por minuto por empresa aberta, mais um `resolve` por tentativa de entrada. O plano gratuito da Cloudflare cobre milhares de empresas abertas ao mesmo tempo.

## 6. Abrir e fechar a empresa

**Abrir** (no launcher do dono):

1. Carrega `company.json` e a chave do dono.
2. Sobe uma escuta local (WebSocket) própria do launcher, **separada do gateway do jogo** (`omsi-net::ws`). O jogo e o launcher não podem disputar a mesma porta.
3. Sobe um túnel `cloudflared` para essa porta. O código de `omsi-net/src/tunnel.rs` já encontra ou baixa o `cloudflared`; ele precisa ser aproveitado sem acoplar o launcher ao resto de `omsi-net`.
4. Registra no serviço e passa a enviar heartbeat a cada minuto.

**Fechar:** `unlist`, derruba o túnel e a escuta. Fechar o launcher fecha a empresa.

A empresa aberta aparece no menu com o estado **Aberta para entradas** / **Fechada**. O dono escolhe se ela abre sozinha quando o launcher abre (padrão: não).

## 7. Protocolo de entrada

Tudo é JSON sobre o WebSocket do dono. O resultado final do passo 6 é gravado no launcher do membro.

1. **Resolver.** O launcher do membro calcula `SHA-256(código)`, chama `GET /v1/resolve/<hash>` e recebe `{address, pubkey}`.
2. **Conectar.** Abre o WebSocket em `address` e pede `hello`. O dono responde com sua `pubkey` e um desafio aleatório. O membro **confere que é a mesma `pubkey` do serviço**; se não for, aborta.
3. **Pedir.** O membro envia `{display_name, member_pubkey, versão do protocolo}`, assinado com a própria chave sobre o desafio.
4. **Aprovar.** No modo `approve`, o launcher do dono mostra "Fulano quer entrar" e espera aceitar ou recusar. No modo `open`, passa direto.
5. **Emitir.** O dono adiciona o membro ao `roster`, sobe `revision`, reassina `company.json` e assina um `Membership`.
6. **Entregar.** O dono envia ao membro `Membership` e a empresa inteira. O membro confere as duas assinaturas com a `pubkey` já conhecida e grava.

Erros e limites:

- **Versão do protocolo diferente:** recusa com mensagem clara, como o multiplayer faz hoje.
- **Pedidos pendentes:** no máximo 20 por empresa, cada um expira em 5 minutos.
- **Tentativas:** limite por origem e por minuto; três pedidos recusados seguidos bloqueiam aquela chave por uma hora.
- **Nome de exibição:** passa pelo mesmo filtro de texto que o launcher já aplica a nomes de servidor (caracteres ocultos, endereços, convites).

## 8. Uso no multiplayer

O multiplayer **não muda de forma**. A empresa entra assim:

1. Quem abre a sessão escolhe, em **Drive**, uma empresa (opcional). O anfitrião carrega a empresa e a lista os membros.
2. Ao entrar, cada jogador apresenta seu `Membership` e prova que tem a chave (assinatura sobre um desafio da sessão). Pode-se reaproveitar o mecanismo de admissão de `omsi-net/src/admission.rs`; **verificar antes** se ele aceita um passo extra de credencial.
3. O anfitrião confere a assinatura do dono, a `revision_min` e a lista de bloqueios.
4. Se válido, aplica o `Assignment` do membro:
   - o `duty` equivale ao comando `duty <jogador> <linha> <tour> <viagem> <parada>` do servidor;
   - o ônibus e a skin entram na lista de buses permitidos (o mecanismo de "Buses of this session" e de frota do servidor);
   - o número de frota é aplicado quando o ônibus tem o campo `number`.
5. Quem não é membro continua podendo entrar na sessão com as regras normais do anfitrião (a empresa é uma camada extra, não um bloqueio).

O anfitrião **precisa ter a empresa** (a versão assinada mais recente que conhece). Se o dono não está na sessão, vale a versão que o anfitrião já tem guardada. Membros que entram trazem a própria cópia; o anfitrião usa a de maior `revision` com assinatura válida do dono.

## 9. Segurança e privacidade

| Risco | Tratamento |
|---|---|
| Código vazado | O dono gera outro; o antigo deixa de resolver. No modo `approve`, ninguém entra sem aprovação. |
| Dono falso | O endereço é conferido pela `pubkey` do serviço e do `hello`; uma assinatura de outro *purpose* não vale. |
| Membro removido continua usando o certificado | Cada nova revisão pode subir `revision_min`; o anfitrião recusa certificados abaixo dela. Membros offline só veem isso quando recebem a revisão nova. É um limite aceito na v1. |
| Perda da chave do dono | **Backup obrigatório**: exportar a empresa (arquivo cifrado com senha) e reimportar em outra máquina. Sem isso, trocar de computador perde a empresa. |
| Enumeração de códigos | Código de 16 caracteres do alfabeto sem ambiguidade (≈ 80 bits), limite de tentativas, serviço guarda só o hash. |
| Dados pessoais | O serviço não guarda nome, nem lista de membros, nem endereço de jogador. O dono vê o nome de exibição que o membro escolheu. |
| Conteúdo do OMSI 2 | A empresa só **referencia** ônibus e skins por nome. Quem não os tem usa o mecanismo de frota do servidor (com consentimento), ou não pode usar aquele ônibus. Nada do OMSI 2 é distribuído pelo serviço. |

Antes de implementar: revisar [SECURITY.md](../SECURITY.md) e [GOVERNANCE.md](../GOVERNANCE.md), porque o projeto passa a ter dados de conta de jogadores pela primeira vez, ainda que locais.

## 10. Interface

No launcher (`launcher/ui`), nova seção **Empresas** no menu, antes de **Drive** e **Servidores**:

- **Minhas empresas:** lista com logotipo, nome, papel (dono ou motorista) e estado (aberta/fechada).
- **Criar empresa:** nome, logotipo, modo do convite.
- **Painel do dono:** membros, pedidos pendentes (aceitar/recusar), código (copiar, gerar outro, pausar), frota, linhas, escala de cada membro.
- **Entrar numa empresa:** campo do código, confirmação do nome e do papel antes de aceitar.
- **Exportar / importar** empresa (backup).
- **No Drive:** seletor "Empresa" ao hospedar e, ao entrar, aviso do que a empresa impõe (linha, ônibus, skin).

Todo texto novo precisa das 29 traduções; o CI já confere isso (`.github/scripts/check_locales.py`).

## 11. Onde mexer no código

| Parte | Onde |
|---|---|
| Modelo, assinatura, certificado | crate novo `omsi-company` (sem dependência de `App`, renderer ou rede, como `omsi-career`) |
| Chaves e assinatura | reaproveitar `omsi-net::hostkey`, ou extrair o necessário para evitar dependência pesada |
| Escuta e túnel do launcher | `omsi-launcher-core`, usando `omsi-net::tunnel` |
| Serviço de endereço | `services/companies/` (Worker + Durable Object, testes como em `services/serverlist/logic.test.mjs`) |
| Telas | `launcher/ui/js` e comandos em `launcher/src-tauri/src/commands.rs` |
| Aplicação no multiplayer | `omsi-lan` (admissão e lista de ônibus) e `omsi-app/src/schedule` (duty) |
| Traduções | `crates/omsi-app/locales` e as do launcher |
| Documentação | `docs/COMPANIES.md` (para jogadores) |

## 12. Fases de entrega

1. **Fase 1: empresa local.** Criar, editar, listar, exportar e importar. Sem rede.
2. **Fase 2: convite.** Serviço de endereço, abrir/fechar, entrada com aprovação, certificado.
3. **Fase 3: sessão** (implementada em parte). O anfitrião de uma sessão (`--company <id>`) deixa ficar só os membros: o jogador manda `company-hi <empresa> <chave>`, o anfitrião responde `company-ask <número>`, o jogador assina `empresa|assento|número` com a chave de membro em duas linhas `company-sig` e o anfitrião confere contra a lista assinada pelo dono (`omsi_company::gate`, pelos comandos da sessão: o protocolo de rede não muda). Aplica a linha (como um `duty`) e o ônibus (expulsa quem dirige outro). Falta: livery e número forçados, servidor dedicado, e ler a empresa por certificado quando o anfitrião não é o dono nem membro.
4. **Fase 4: acabamento** (implementada em parte). Feito: a escala por turnos (dias e horas por membro, assinada com a empresa e avisada na entrada), o histórico por membro (o que o anfitrião viu: sessões, tempo e última vez; fica no `companies.json` do anfitrião, fora da empresa assinada) e *Atualizar com o dono* (o membro guarda o código com que entrou e pede de novo a cópia nova). Mudou: **não usa `omsi-career`**, porque o histórico da carreira (distância, notas) é o que o jogador diz de si, e o anfitrião só deve guardar o que viu; e **não há `revision_min`**, porque a admissão confere a lista da empresa, não um certificado: tirar um membro assina uma revisão sem ele e o anfitrião relê o arquivo a cada 10 s. O `revision_min` voltaria a fazer sentido se um anfitrião que não é dono nem membro admitisse só por certificado (ainda não existe).
5. **Depois:** papel de gerente que assina mudanças, empresas em vários anfitriões, ranking opcional.

## 13. Testes

- **Unitários (Rust):** assinatura e verificação, rejeição de `purpose` trocado, certificado adulterado, revisão antiga, expiração, código de convite (formato, alfabeto, hash).
- **Serviço:** registrar, heartbeat, expirar, rotacionar, limites por origem, resposta idêntica para código inexistente. Mesmo estilo de `logic.test.mjs`.
- **Integração:** dono e membro em duas instâncias do launcher; entrada com `approve` e `open`; dono fecha a empresa no meio do pedido; versão de protocolo diferente.
- **Multiplayer:** anfitrião com empresa, membro com certificado válido, expirado, revogado e de outra empresa; jogador sem empresa continua entrando.
- **Manual:** entrada pela internet de verdade, através do túnel, com o `cloudflared` real e arquivos reais do OMSI 2.

## 14. Perguntas em aberto

1. O `HostKey` serve para assinar empresas, ou convém extrair um tipo de chave mais geral? Ele deriva um id de sessão da chave pública (`session()`), e a empresa precisa de um id próprio.
2. O `omsi-launcher-core` já depende de `omsi-net` (para reaproveitar o túnel)? Se não, qual o custo de puxar essa dependência?
3. O mecanismo de admissão (`admission.rs`) aceita uma credencial extra no `join`, ou o protocolo da sessão precisa de uma versão nova?
4. Quem hospeda o serviço de endereço e arca com o limite da Cloudflare? Hoje `presence` e `serverlist` são do projeto.
5. O papel de gerente entra na v1? Eu deixaria para depois: ele obriga a ter mais de uma chave que assina mudanças.
