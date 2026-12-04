# Ranking de 24h para as primeiras postagens do loop — design

## Intenção

Conta que entra no loop deve começar postando os vídeos que mais viralizaram no primeiro dia nas outras contas,
em vez de gastar os primeiros posts com vídeos sorteados que podem ser fracos.

## Objetivos

- Ranquear cada vídeo do pool pelo desempenho nas **primeiras 24h** após a postagem, na média de todas as contas
  da organização que o postaram.
- Os **10 primeiros posts** de cada conta no loop seguem o ranking; depois, volta ao sorteio atual.

## Fora do escopo

- Tela para ver o ranking (só a ordem de postagem muda).
- Compensar o tamanho da conta (conta grande infla a nota). Revisitar se um vídeo fraco subir por isso.
- Dados retroativos: a API da Meta só dá o acumulado do post, sem quebra por dia. O ranking começa vazio.

## Restrições

- Hoje o sync de insights sobrescreve views/alcance com o valor mais recente — não existe "primeiro dia" guardado.
- A regra atual de não repetir o mesmo vídeo em várias contas no mesmo dia continua valendo.
- Só entram posts de contas com permissão de insights; o sync roda de hora em hora e já reconsulta posts com menos de 3 dias.

## Abordagens

1. **Foto de 24h no próprio post + ranking calculado na hora da escolha (escolhida).** Sem tabela nem job novos;
   uma consulta a mais por agendamento, leve no volume atual.
2. Tabela de ranking materializada por job periódico. Mais peças e ranking atrasado; só compensa com milhares de posts/dia.
3. Buscar o primeiro dia retroativamente na Meta. Inviável: insights de mídia não têm quebra diária.

## Design

**Foto de 24h** (`account_media`): novos campos `views_24h`, `reach_24h`. No update de insights por mídia em
`src/jobs/insights-sync.ts`, preenche os dois uma única vez, quando o post tem entre 24h e 30h de idade e os campos
ainda estão vazios. Fora dessa janela (ex.: sync atrasado) o post fica sem foto, para não registrar valor inflado.

**Nota do vídeo**: média de `coalesce(views_24h,0) + coalesce(reach_24h,0)` por `media_asset_id`, ligando
`account_media.published_job_id → publication_jobs.direct_media_asset_id`, considerando só posts com foto, de
qualquer conta da organização, restrito aos vídeos do pool do loop.

**Escolha** (`scheduleNextLoopJob` / `chooseLoopMedia` em `src/server/automation.ts`):
- "Fase de ranking" = a conta tem menos de 10 jobs `PUBLISHED` neste loop.
- Na fase de ranking, candidatos = vídeos do pool (já filtrado por tipo de mídia/imagem a cada N) que têm nota, que
  a conta ainda não usou no loop (`used_media_ids`) e que ela nunca publicou em lugar nenhum (histórico de jobs
  `PUBLISHED` da conta — `used_media_ids` é zerado quando a conta sai e volta ou a mídia volta ao pool),
  limitados aos 10 de maior nota.
  Escolhe o menos usado pelas outras contas hoje; empate → maior nota.
- Sem candidatos ranqueados (ranking vazio ou esgotado) ou fora da fase → regra atual, sem mudança.

## Decisões minhas (para conferir)

- N = 10 fixo, sem configuração por loop.
- Nota = views + alcance somados, peso igual.
- Janela de captura da foto: 24h a 30h.
- Conta da fase = jobs publicados neste loop (falhas não contam).

## Decididos depois da revisão (deixar como está)

- Contas novas de loops diferentes com a mesma pasta podem postar o mesmo vídeo do topo no mesmo dia (a regra de
  "não repetir hoje" só olha o próprio loop).
- Sem nota mínima: um vídeo com nota fraca ainda passa na frente dos vídeos sem nota enquanto o ranking enche.

## Para quem implementar

- Migração seguindo o padrão de `db/migrations/` e `src/db/schema.ts`.
- Testes: unitário de `chooseLoopMedia` (fase de ranking, desempate, fallback) em `tests/unit/automation.test.ts`;
  integração da captura de 24h em `tests/integration/insights-sync.integration.test.ts`.
