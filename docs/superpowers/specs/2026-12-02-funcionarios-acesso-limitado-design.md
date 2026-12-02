# Funcionários com acesso limitado por aba

## Intenção
Cada cliente (login de dono) cria logins próprios para funcionários. O funcionário entra com e-mail e senha dele, cai na conta do dono e só acessa as abas que o dono marcou. Dentro de uma aba liberada, pode tudo (ver, criar, editar, excluir).

## Não-objetivos
- Limitar o funcionário a certas contas do Instagram.
- Modo "só ver" por aba.
- Um funcionário atendendo vários clientes (`users.email` é único no sistema).

## Abordagens consideradas
- **Só esconder o menu**: não protege; o funcionário abre a URL direto. Descartada.
- **Trava central por caminho (proxy)**: server actions podem ser disparadas a partir de uma página liberada com o ID de uma ação de outra aba. Descartada.
- **Escolhida: cada página, server action e rota de API declara sua aba** (`requireAdmin("campanhas")`) e a checagem acontece no servidor. Mais arquivos tocados, mas mecânico e é o único que de fato bloqueia.

## Desenho
- **Banco**: `organization_members.allowed_tabs text[]`. OWNER/ADMIN sempre acesso total (a coluna é ignorada); funcionário = `MEMBER` e só acessa as abas da lista (NULL = nenhuma).
- **Abas marcáveis**: dashboard, contas, meta-apps, analises, grupos, midias, downloader, campanhas, loops, escalas, fila, configuracoes. Subpáginas seguem a aba-mãe (`contas/[id]`, `analises/banidas`, `fila/historico`, `campanhas/nova`, `campanhas/[id]`).
- **Checagem**: `currentUser()` já consulta o banco a cada request; passa a trazer `allowed_tabs`. Aba negada em página → redirect para a primeira aba liberada; em action/API → erro 403. Mudança de abas ou remoção vale no próximo clique (sem relogar). Remoção também incrementa `session_version`.
- **Ação usada em mais de uma aba**: pertence a qualquer uma das abas que a usam (passa se o funcionário tiver uma delas).
- **Aba "Funcionários"** (só dono/admin): listar, criar (e-mail + senha temporária + checkboxes), editar abas, gerar nova senha temporária, remover. Tudo registrado em `audit_logs`.
- **Primeiro acesso**: reaproveita `must_change_password` → `/alterar-senha` → primeira aba liberada. Login também cai na primeira aba liberada.
- **Menu**: mostra só as abas liberadas; "Funcionários" só para dono/admin; "Clientes" (plataforma) inalterado.

## Restrições
- Branch `redegestor` (a `main` está congelada para o App Review); levar à `main` depois.
- Migration nova em `db/migrations` (drizzle), aplicada no start do web.
