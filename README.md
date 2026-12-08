# Doctor Prime · Plataforma de Parceiros Locais

Aplicação web completa da campanha B2B de parceiros da Doctor Prime: landing page, QR Code exclusivo por estabelecimento, rastreamento da origem de cada lead, painel administrativo, área do parceiro, conversões e comissões de R$ 45,00 por fechamento válido.

## Como testar agora (demonstração local)

Requisito: Node.js 22 ou superior.

```bash
npm install
npm run seed:demo      # cria o banco com dados de demonstração
npm start              # abre em http://localhost:3000
```

| Perfil | Login | Senha | Onde entra |
|---|---|---|---|
| Administrador | admin@demo.doctorprime.com.br | DoctorPrime2026 | /entrar → painel completo |
| Comercial | comercial@demo.doctorprime.com.br | Comercial2026 | /entrar → leads, parceiros e relatórios |
| Parceiro (Padaria Pão da Vila) | parceiro@demo.doctorprime.com.br | Parceiro2026 | /entrar → área do parceiro |

Para simular um cliente lendo o QR Code: no painel, abra um parceiro, copie o endereço `/p/…` que aparece embaixo do QR Code e abra em uma janela anônima (ou leia o QR com o celular, se o computador estiver na mesma rede). A página mostra “Você chegou por indicação de…”, e o lead enviado aparece no painel já com o parceiro de origem.

Para recomeçar a demonstração do zero, apague a pasta `data/` e rode `npm run seed:demo` de novo.

## Teste automatizado de ponta a ponta

```bash
npm test
```

Sobe a aplicação real com um banco vazio e percorre o roteiro completo, com 24 verificações:

- login do administrador e cadastro do parceiro;
- QR Code gerado, PNG de 2400 px e SVG;
- leitura do QR e envio do formulário;
- lead gravado com o parceiro de origem;
- mudança para Convertido, gerando a comissão de R$ 45,00;
- primeiro acesso do parceiro com troca de senha obrigatória;
- indicadores e comissão corretos na área do parceiro;
- aprovação e pagamento da comissão.

Também cobre os casos de segurança e as regras de negócio:

- **Isolamento:** um parceiro tentando ver dados de outro é bloqueado.
- **Atribuição:**
  - duplicidade de leads é evitada;
  - a atribuição continua depois que o visitante sai e volta;
  - a atribuição expira no fim da janela configurada;
  - o modelo “primeiro parceiro” é respeitado.
- **Comissões:**
  - o estorno é bloqueado quando a comissão já foi paga;
  - um parceiro desativado perde o acesso.
- **Proteções:** validações, CSRF, campo anti-robô e anonimização LGPD.

## Publicação (Railway)

O passo a passo completo, para quem não é técnico, está no guia **Doctor Prime Parceiros — Como colocar o sistema no ar**. Resumo:

1. Suba o conteúdo desta pasta para um repositório privado no GitHub e crie um serviço na Railway a partir dele. O `Dockerfile` e o `railway.json` já estão prontos.
2. Conecte um **volume** ao serviço (qualquer caminho, ex.: `/data`). O banco vai para o volume automaticamente. Sem volume, o sistema se recusa a iniciar, para não perder dados.
3. Em **Variables**, crie só `ADMIN_EMAIL` (login do primeiro administrador). A senha provisória aparece nos logs e é trocada no primeiro acesso.
4. Gere o domínio em **Settings › Networking** e faça um **Redeploy**: o endereço dos QR Codes passa a ser o domínio da Railway.
5. Domínio próprio (ex.: `parceiros.doctorprime.com.br`): adicione em **Custom Domain**, crie o CNAME no DNS da Doctor Prime e defina `PUBLIC_BASE_URL`. Faça isso **antes de imprimir os totens**.

O que o sistema configura sozinho na Railway:

- **Banco:** dentro do volume (`RAILWAY_VOLUME_MOUNT_PATH`), salvo se `DATABASE_PATH` for definido. Se o banco ficar fora do volume, o sistema não inicia.
- **Chave secreta:** se `APP_SECRET` não for definida, é gerada uma vez e guardada no volume (`app-secret.key`).
- **Endereço dos QR Codes:** `PUBLIC_BASE_URL`, senão o domínio gerado pela Railway. Se ainda for `localhost`, o painel mostra uma faixa vermelha.
- **Administrador:** criado com `ADMIN_EMAIL`. `ADMIN_PASSWORD` é opcional; se faltar ou for fraca, o sistema gera uma senha provisória.

A aplicação também roda em qualquer servidor com Docker ou Node.js 22 (`npm ci --omit=dev --ignore-scripts && npm start`).

Se o administrador perder o acesso, outro administrador redefine a senha em **Usuários**. Se ninguém tiver acesso, rode no servidor:

```bash
npm run create-admin -- email@doctorprime.com.br "Nome"
```

O comando mostra uma senha provisória.

**Backup:** o banco inteiro é o arquivo `doctorprime.db` no volume (a chave `app-secret.key` fica ao lado). Ative os backups do volume na Railway ou copie o arquivo periodicamente (`sqlite3 doctorprime.db ".backup copia.db"`).

## O que precisa ser conectado ou fornecido

| Item | Onde | Situação |
|---|---|---|
| Logo oficial | `public/img/logo.svg` (fundo claro), `public/img/logo-white.svg` (versão oficial para fundo azul) e `public/img/favicon.svg` | logos oficiais em uso |
| Domínio definitivo | variável `PUBLIC_BASE_URL` | **definir antes de imprimir os totens**: QR impresso não muda |
| Vídeo institucional (35 s) | Configurações › Landing page (YouTube, Vimeo ou .mp4) | aguardando arquivo |
| Depoimentos reais e autorizados | Configurações › Landing page | demonstração usa textos de exemplo marcados |
| Textos da página | Configurações › Landing page (título e apoio) | validar com a Doctor Prime |
| E-mail de privacidade (LGPD) | Configurações › Privacidade | definir |
| WhatsApp da Doctor Prime | Configurações › Landing page | opcional |
| Envio de leads para CRM/WhatsApp | Configurações › Integrações (webhook Make, Zapier, n8n) | opcional, pronto para uso |

A política de privacidade (`/privacidade`) foi escrita para esta campanha e deve ser revisada pelo jurídico ou DPO da Doctor Prime.

## Como o rastreamento funciona

1. Cada QR Code aponta para `https://dominio/p/<token>`. O token tem 8 caracteres aleatórios e é único.
2. Cada leitura grava um acesso: parceiro, QR, data e hora, aparelho e se é a primeira visita daquele navegador. Pré-visualizações de link (WhatsApp, robôs) não contam.
3. O visitante recebe cookies próprios: um identificador aleatório e a atribuição assinada com HMAC, que não pode ser forjada. Os dois valem pela **janela de atribuição** (30 dias por padrão, configurável).
4. A atribuição também fica gravada no servidor, ligada ao visitante, e no armazenamento local do navegador. Se a pessoa fechar a página e voltar dias depois, o parceiro continua identificado, mesmo que um dos mecanismos falhe.
5. Ao enviar o formulário, o sistema procura a origem nesta ordem: cookie assinado, visitante reconhecido no servidor, navegador, acesso direto. O cliente nunca precisa dizer onde conheceu a Doctor Prime.
6. Se a pessoa ler QR Codes de dois parceiros, por padrão o primeiro mantém a indicação. Dá para trocar para “último QR lido” em Configurações.
7. O mesmo WhatsApp ou e-mail dentro de 90 dias (configurável) vira um reenvio no lead existente, não um lead novo.

## Regras de comissão

- Marcar o lead como **Convertido** registra a conversão (data, contrato, plano). Se o lead veio de parceiro, gera a comissão com status **Pendente** e o valor vigente (R$ 45,00, configurável).
- Fluxo: **Pendente → Aprovada → Paga**. O pagamento é registrado por parceiro, com data, forma e comprovante.
- Se o lead deixar de ser Convertido, a comissão é **cancelada**. Se ela já tiver sido paga, a mudança é bloqueada.
- Lead sem parceiro (acesso direto) gera conversão, mas não gera comissão.
- Alterar o valor da comissão vale apenas para novas conversões.

## Segurança e LGPD

- **Acesso:**
  - senhas com bcrypt e mínimo de 10 caracteres, com troca obrigatória no primeiro acesso;
  - sessões no servidor, revogadas ao trocar a senha, desativar o usuário ou desativar o parceiro;
  - limite de tentativas de login;
  - token CSRF em todo formulário do painel.
- **Perfis:** Administrador (tudo), Comercial (leads, parceiros e relatórios) e Parceiro (somente os próprios dados; o identificador do parceiro vem da sessão, nunca da URL).
- **Dados do cliente final:**
  - o parceiro vê apenas primeiro nome e inicial, data e andamento, nunca telefone ou e-mail;
  - o IP é guardado só como hash irreversível;
  - o consentimento é registrado com data e versão do texto.
- **Direitos do titular:** anonimização de lead a pedido (apaga os dados pessoais e mantém os números) e log de auditoria das ações administrativas.
- **Proteções técnicas:**
  - cabeçalhos de segurança (CSP, HSTS em produção);
  - limite de envios do formulário por IP;
  - campo anti-robô;
  - CSV protegido contra injeção de fórmulas.

## Estrutura

```
server.js                 entrada da aplicação
src/
  app.js                  Express, segurança e middlewares
  config.js  db.js        configuração e banco (esquema SQLite)
  auth.js                 login, sessões, perfis, CSRF, auditoria
  tracking.js             leitura do QR, cookies e atribuição
  services/               parceiros e QR, leads, comissões, estatísticas, webhook
  routes/                 páginas públicas, painel administrativo, área do parceiro
views/                    telas (EJS)
public/                   CSS, JavaScript, fontes, logo
scripts/                  dados de demonstração e criação de administrador
test/e2e.test.js          teste de ponta a ponta
```

**Banco (tabelas):** `users`, `partners`, `qr_codes`, `visitors`, `visits`, `leads`, `lead_events`, `conversions`, `commissions`, `payments`, `sessions`, `settings`, `audit_log`.

**Endereços principais:**

- `/`: landing page;
- `/p/<token>`: entrada do QR Code;
- `/entrar`: login de todos os perfis;
- `/admin`: painel administrativo;
- `/parceiro`: área do parceiro;
- `/privacidade`: política de privacidade;
- `/healthz`: verificação de saúde do servidor.
