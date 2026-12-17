# Diagnóstico — Suspensão de contas de Instagram (~15 posts)

**Data:** 2026-12-17 · **Sessão:** 1 (Diagnóstico, somente leitura — nada foi alterado)
**Tema:** contas novas (instagestor) sendo suspensas com ~15 posts; contas antigas (redegestor) duram 20+ dias.
**Método:** auditoria do código (fonte da verdade do *comportamento*), ancorada na documentação oficial da Meta e na política de conteúdo de 2026. Os *valores de configuração em produção* (settings e loops por organização) ainda precisam ser lidos — ver Apêndice A; eles confirmam quantitativamente, mas não mudam as causas.

---

## 1. Sintomas (como o usuário descreve) + leitura técnica

1. **Contas novas caem com ~15 posts** (às vezes menos, às vezes mais). → Padrão clássico de conta **sem reputação** punida na janela mais frágil (primeiros dias/posts). O número não é um limiar da Meta; é onde o padrão é sinalizado.
2. **Contas antigas (redegestor) duram 20+ dias.** → Essas contas **atravessaram** a janela frágil e/ou foram criadas sob um regime mais gentil, antes das features recentes de automação agressiva.
3. **O eixo real é conta NOVA × conta ANTIGA — não instagestor × redegestor.** Atualização do usuário (2026-12-17): **contas novas no redegestor também caem.** Como a única diferença de código entre os dois é qual Meta App o OAuth usa ([env.ts:32-35](src/lib/env.ts#L32-L35)) e **toda a lógica de publicação é idêntica**, a hipótese do app (H6) está **DESCARTADA**. A durabilidade é função de **idade/reputação da conta** + **regime de publicação** + **originalidade do conteúdo**.

---

## 2. Sumário executivo — causas raiz → sintoma

A integração é **100% oficial** (Graph API `graph.instagram.com`, escopo `instagram_business_content_publish`, Business Login aprovado — [meta-instagram.ts:79-99](src/providers/meta-instagram.ts#L79-L99)). **A suspensão não é por "bot/API privada detectada".** É o sistema de integridade da Meta julgando **comportamento + conteúdo** de uma conta sem reputação. As causas raiz, em ordem de peso:

- **C1 — Conta nova publica em volume máximo desde o minuto zero.** O warmup (único freio real) vem **desligado por padrão**; ao conectar, a conta herda `warmup_profile = NULL` e `is_new_account = false`, então nem o amortecimento de "2× intervalo" se aplica. Resultado medido: **até 40 posts no 1º dia** (tabela §5). → explica diretamente "cai com ~15 posts em horas/1 dia".
- **C2 — A conta é jogada num loop automaticamente ao conectar** (auto-enroll), começando a postar sozinha, sem nenhum período de estabelecimento. → explica "todas as novas estão assim".
- **C3 — Conteúdo não original, o mesmo clipe repetido entre contas.** O pool de mídia é compartilhado e distribuído entre as contas do loop (reels baixados sendo repostados), e os ~10 primeiros posts de cada conta nova saem do mesmo top ranqueado ([automation.ts:490](src/server/automation.ts#L490), [:519-524](src/server/automation.ts#L519-L524)) → **alta sobreposição de conteúdo entre contas novas**. A detecção da Meta é **perceptual** (pixels + áudio), então o mesmo clipe tem **a mesma impressão digital em todas as contas**, independente de metadados/re-encode. Isso é sinal de coordenação/inautenticidade, além de "não original" pela política de 2026. Ver §4b.
- **C4 — Cadência robótica 24/7.** Posts a cada 20–40 min, sem pausa noturna, ritmo de máquina. → assinatura comportamental de automação.

As contas antigas sobreviveram porque passaram a janela frágil sob regime mais leve e **ganharam reputação com o tempo** — não porque o redegestor seja "mais seguro" por natureza. **Contas novas caem nos dois sistemas.**

---

## 3. Mapa do fluxo (origem → publicação → queda)

```
OAuth connect (accounts.ts:390)
  └─ INSERT instagram_accounts
       warmup_profile = settings.default_warmup_profile   ← NULL por padrão (C1)
       is_new_account = false (default do schema; NÃO setado no INSERT)  ← (C1/C3 do amortecimento)
  └─ autoEnrollNewAccount (accounts.ts:448 → automation.ts:748)         ← (C2)
       entra no loop settings.auto_enroll_loop_id e já é agendada

Agendamento por conta (automation.ts:546 scheduleNextLoopJob)
  ├─ effectiveLoopLimits (automation.ts:308)   ← dailyLimit e intervalo "efetivos"
  │     dailyLimit = min(loop.daily_limit_per_account(=40), warmup?.dailyLimit ?? 40, 50)
  │     multiplier = (!warmup && is_new_account) ? 2 : 1   ← com is_new=false, fica 1 (C1)
  ├─ chooseLoopMedia (automation.ts:497)        ← pool COMPARTILHADO; espalha entre contas, mas repete entre contas (C3)
  └─ accountWarmupAllowedAt (account-warmup.ts) ← só freia se houver perfil de warmup

Worker publica (queue.ts) via Graph API
  └─ respeita a quota content_publishing_limit (queue.ts:660) ← hoje 50/dia; 40 passa sem ser barrado

Queda: a Meta passa a rejeitar auth (190/401/403) → markAccountUnavailableIfCurrent
  (account-availability.ts:22) → status REAUTH_REQUIRED/ERROR, active_ended_at,
  audit ACCOUNT_UNAVAILABLE com snapshot de dias ativos.   ← é aqui que medimos "quantos posts até cair"
```

---

## 4. Evidências (arquivo:linha)

| # | Fato | Evidência |
|---|---|---|
| E1 | Warmup é **opcional** e nulo = sem freio nenhum | [account-warmup.ts:11-21](src/lib/account-warmup.ts#L11-L21) (`if (!profile) return null`) |
| E2 | Ao conectar, a conta herda `default_warmup_profile` (NULL por padrão) | [accounts.ts:417-418](src/server/accounts.ts#L417-L418); default da UI = "OFF" [configuracoes/page.tsx:93](src/app/(dashboard)/configuracoes/page.tsx#L93); migrations [0027](db/migrations/0027_warmup_default_off.sql)/[0029](db/migrations/0029_warmup_default_setting.sql) |
| E3 | `is_new_account` **não** é setado no INSERT → fica `false` → sem o amortecimento de 2× | [accounts.ts:407-418](src/server/accounts.ts#L407-L418) (coluna ausente) + default [schema.ts:179](src/db/schema.ts#L179) + regra [automation.ts:336](src/server/automation.ts#L336) |
| E4 | Limite diário padrão do loop = **40** (teto permitido 200); cadência padrão **20–40 min** | [schema.ts:308-312](src/db/schema.ts#L308-L312) |
| E5 | **Faixas por tamanho de conta (tiered) desligadas por padrão** — existe um freio pronto e não usado | [schema.ts:313-317](src/db/schema.ts#L313-L317) |
| E6 | Conta nova é **auto-matriculada** num loop ao conectar e já agendada | [accounts.ts:446-453](src/server/accounts.ts#L446-L453) → [automation.ts:748-781](src/server/automation.ts#L748-L781) |
| E7 | Pool de mídia **compartilhado** entre contas; `no_repeat` padrão `false` | [schema.ts:383-408](src/db/schema.ts#L383-L408) ([:320](src/db/schema.ts#L320)); seleção [automation.ts:497-544](src/server/automation.ts#L497-L544) |
| E8 | A flag `INSTAGRAM_DIRECT_CONNECT` só muda **qual Meta App** o OAuth usa — nada no comportamento de postagem | [env.ts:32-35](src/lib/env.ts#L32-L35); [oauth/start/route.ts:22-30](src/app/api/instagram/oauth/start/route.ts#L22-L30) |
| E9 | A quota oficial é respeitada; hoje são **50/24h** (código lê ao vivo), então 40/dia **passa** | [queue.ts:660-662](src/jobs/queue.ts#L660-L662); [meta-instagram.ts:381-404](src/providers/meta-instagram.ts#L381-L404); [docs Meta](https://developers.facebook.com/docs/instagram-platform/content-publishing/) |
| E10 | A queda é detectável no banco (status + `active_ended_at` + audit) | [account-availability.ts:22-41](src/jobs/account-availability.ts#L22-L41) |

**Regime medido de uma conta nova por perfil** (aritmética exata sobre as constantes de E1/E4; loop a 40/dia):

| Perfil | Limite dia 1 | Espaçamento dia 1 | Posts nos 1os 8 dias | Dias até 15 posts |
|---|---|---|---|---|
| **OFF (padrão hoje)** | **40** | 20–40 min | 40,40,40,40,40,40,40,40 | **1** |
| EXPRESS | 2 | 12 h | 2,6,40,40,40,40,40,40 | 3 |
| FAST | 2 | 12 h | 2,6,12,40,40,40,40,40 | 3 |
| BALANCED | 2 | 12 h | 2,2,4,4,8,8,12,12 | 5 |
| CONSERVATIVE | 2 | 12 h | 2,2,2,2,4,4,4,4 | 6 |

> Observação crítica: mesmo BALANCED/CONSERVATIVE, ao **terminar** o warmup, saltam para **40/dia** (penhasco). O volume de regime permanente também é alto demais — ver Onda 1.

---

## 4b. Como a Meta analisa conteúdo não original hoje (e por que metadados não ajudam)

**Mudar metadados por conta NÃO faz diferença.** A detecção é **perceptual**, calculada a partir dos **pixels e do áudio**, não dos bytes/metadados do arquivo. Re-encode, redimensionar, trocar formato, cortar as pontas e apagar metadados deixam a impressão digital **praticamente intacta**; o áudio é casado em separado por espectrograma. A Meta usa hashing perceptual + modelos de cópia tipo **SSCD (Self-Supervised Copy Detection)**, comparando por **similaridade** (não igualdade exata), com limiares não públicos. Fontes: [Perceptual hashing (Wikipedia)](https://en.wikipedia.org/wiki/Perceptual_hashing), [Digital Fingerprinting: A Survey (arXiv)](https://arxiv.org/pdf/2408.14155).

Consequência direta para a rede de contas: como o **mesmo clipe** gera a **mesma impressão digital em todas as contas**, randomizar metadados por conta **não esconde** que N contas suas postaram o mesmo vídeo — que é justamente o sinal de **coordenação**. Esforço gasto em "trocar hash" é esforço contra o que os sistemas deles foram feitos para vencer, e arrisca o app Tech Provider inteiro.

**Política de conteúdo original (vigente desde 30/04/2026):** estendida de Reels para fotos e carrosséis. Conta que posta majoritariamente material que **não criou** sai das **recomendações** para não seguidores. Só borda/marca-d'água/legenda **não** torna original; contam voz, comentário, overlay educativo, edição significativa, remix, ou conteúdo que você filmou/produziu. Elegibilidade volta em janela móvel de **~30 dias** com parcela alta de conteúdo original. Fontes: [Instagram Original Content Rules 2026 (growthviral)](https://growthviral.co/instagram-news/instagram-original-content-policy/), [eMarketer](https://www.emarketer.com/content/instagram-s-algorithm-clamps-down-on-repurposed--unoriginal-photos-posts), [Tubefilter](https://tubefilter.com/2026/04/30/instagram-removes-algorithm-recommendations-repost-content-aggregator).

**Distinção que importa para o sintoma:** a política de conteúdo original pune **alcance** (sai das recomendações), **não** suspende por si só. A **suspensão** das contas novas vem do **regime comportamental** (volume/idade/zero reputação) somado ao sinal de **inautenticidade/coordenação** (conteúdo reciclado e repetido entre contas) e a eventuais **denúncias de direitos** (repostar reel de terceiro). Não confundir os dois efeitos.

---

## 4c. Linha do tempo da mudança do ranking (git)

| Data | Commit | Mudança | Branch |
|---|---|---|---|
| 04/12/2026 | `1a7a5f4` (+ fix `01a1d52`) | **Ranking dos 10 primeiros posts da conta** (antes: sorteio) | redegestor |
| 11/12/2026 | `3d95389` + merge `6dcaba5` | Auto-matrícula de conta nova + ranking chega na main (instagestor) | ambos |
| 16/12/2026 | `c6ff8f1` | Espera fixa do 1º post | ambos |

**O que o commit `1a7a5f4` mudou em [chooseLoopMedia](src/server/automation.ts#L497):** antes, os primeiros posts eram **sorteados** entre os inéditos do dia menos usados pelas outras contas (ramo `fresh`/`random`). Depois, quando `firstDayScores` está preenchido (conta com `published < 10`), entra o ramo `ranked`: ordena por nota de 24h (views+reach) e pega os de maior nota — **iguais para todas as contas**. Consequência: as contas novas passam a nascer postando **o mesmo top de clipes**, elevando a sobreposição de conteúdo entre contas exatamente na janela frágil.

**Janela limpa p/ análise (redegestor):** 04/12→10/12 o ranking entrou praticamente isolado (auto-matrícula só em 11/12), então a comparação antes×depois de 04/12 atribui bem o efeito ao ranking. No instagestor as mudanças chegaram juntas (11/12) → confundidas.

---

## 5. Placar de hipóteses

| H | Hipótese | Veredito | Base |
|---|---|---|---|
| **H1** | Contas novas postam em volume máximo por falta de warmup (default OFF; não setado ao conectar) | **CONFIRMADA (código)** · valor em prod a confirmar (Ap. A-1) | E1, E2, E3, §5 |
| **H2** | Auto-enroll joga a conta nova num loop imediatamente, sem estabelecimento | **CONFIRMADA (código)** · `auto_enroll_loop_id` em prod a confirmar (A-2) | E6 |
| **H3** | `is_new_account=false` ao conectar anula até o amortecimento de 2× | **CONFIRMADA (código)** | E3 |
| **H4** | Volume (40/dia) e cadência (20–40 min, 24/7) altos demais para conta nova; e abaixo do teto de 50, então não são barrados | **CONFIRMADA p/ defaults** · valores reais por loop a confirmar (A-3) | E4, E9, §5 |
| **H5** | Conteúdo não original + o MESMO clipe repetido entre contas → inautenticidade/coordenação/direitos | **CONFIRMADA (fator contribuinte)** — arquitetura (E7) + detecção perceptual (§4b); magnitude a medir (A-4/A-6) | E7, §4b |
| **H6** | Diferença redegestor×instagestor = concentração num único app (direct-connect) | **DESCARTADA** — usuário observou que contas novas no redegestor também caem; o app não é a causa. Eixo real = conta nova × antiga | §1.3, E8 |
| **H7** | Nenhum estabelecimento da conta (bio/foto/seguidores/atividade orgânica) antes da automação | **CONFIRMADA (código)** — nada exige isso | §3 |
| **H8** | Suspensão por estourar a quota de API da Meta | **DESCARTADA** — a quota é respeitada e só atrasa posts; erro de quota não suspende conta | E9 |
| **H9** | O **ranking dos 10 primeiros posts** (desde 04/12) faz toda conta nova postar os mesmos top clipes → máxima sobreposição entre contas na janela frágil → acelera suspensão | **PLAUSÍVEL (forte)** — mecanismo confirmado no código + timeline bate; falta confirmar com dados (A-7) | §4c, E7, A-7 |

---

## 6. Plano de correção em ondas

Princípio: **os freios já existem no produto** (warmup, tiered limits, first-post delay, default warmup, `no_repeat`). A maior parte da Onda 1 é **ligar o que está desligado** — pouco ou nenhum código. Implementar na Sessão 2, com backup e checkpoints.

### Onda 0 — Medir o estado real (antes de mudar nada)
Rodar as consultas do Apêndice A em produção (somente leitura) para: confirmar `default_warmup_profile`, `auto_enroll_loop_id`, limites/intervalos reais de cada loop, a curva "posts até cair" por coorte e por `meta_app_id`. **Exportar o snapshot** (vira o baseline das metas §7).

### Onda 1 — Ligar os freios que já existem (alto impacto, ~0 código)
1. **Definir `default_warmup_profile = CONSERVATIVE`** em Configurações. Efeito (§5): conta nova passa de ~40 posts no dia 1 para 2/dia na 1ª semana, com 12 h entre posts. Cobre C1 e, de quebra, C4 na fase inicial. *(config; zero código)*
2. **Baixar o volume de regime permanente**: ligar `tiered_limits` nos loops (E5) ou reduzir `daily_limit_per_account` para algo humano (sugestão inicial: 6–10/dia) e abrir o intervalo (ex.: 60–120 min). Remove o "penhasco" pós-warmup. *(config por loop)*
3. **Auto-enroll**: apontar `auto_enroll_loop_id` para um loop de **aquecimento** dedicado (tiered/baixo volume) **ou** desligar o auto-enroll e matricular manualmente após estabelecer a conta. *(config)*
4. **Belt-and-suspenders no código**: setar `is_new_account = true` no INSERT de conexão ([accounts.ts:407-418](src/server/accounts.ts#L407-L418)) para que, mesmo com warmup OFF, valha o amortecimento 2×. *(1 linha; TDD: teste RED mostrando regime atual de conta recém-conectada → GREEN com o freio)*

### Onda 2 — Autenticidade de conteúdo (ataca C3/H5)
5. Reduzir duplicação entre contas: ligar `no_repeat` e preferir **pools distintos por conta/nicho** em vez de um pool único repostado em toda a rede.
6. Processo de conteúdo: transformar o reel (corte/edição/legenda própria/áudio), creditar a origem, não repostar material de terceiros sem direito. (Operacional; a Meta trata reposte não transformado como não original — ref. §4 E9 e buscas.)

### Onda 3 — Estabelecimento da conta antes da automação (ataca C2/H7)
7. Janela mínima de "assentamento": bio + foto + alguns posts manuais + alguns dias antes de entrar no loop (pode ser política operacional; opcionalmente um gate no auto-enroll por idade da conta).

### Onda 4 — App/infra (só após A-5 apontar)
8. Se A-5 mostrar taxa de queda maior sob o app único: distribuir contas entre múltiplos Meta Apps (como o redegestor já faz) e/ou isolar IP de saída do worker por grupo de contas. **Não** mexer aqui antes dos dados.

---

## 7. Metas mensuráveis

| Métrica | Hoje (preencher na Onda 0) | Alvo | Como medir |
|---|---|---|---|
| Mediana de posts PUBLISHED até REAUTH/ERROR (contas conectadas < 30 d) | ~15 (relato) | > 100 / sem queda em 30 d | Apêndice A-4 |
| Taxa de REAUTH_REQUIRED em 30 d (coorte de contas novas) | ? | < 10% | A-4 / `reconnectStatsByMode` |
| % de contas novas com warmup ativo | ~0% | 100% | A-1 |
| Posts/dia/conta na 1ª semana | até 40 | ≤ 2→4 (ramp) | A-3 + §5 |
| Duplicação de mídia entre contas no mesmo dia | ? | ↓ | A-4 |
| Taxa de queda por `meta_app_id` | ? | sem diferença relevante | A-5 |

---

## 8. Achados colaterais (prioridade própria)

- **AC1 (médio):** `daily_limit_per_account` aceita até **200** ([schema.ts:343](src/db/schema.ts#L343)), muito acima do teto da Meta (50). Convém limitar o teto de configuração para evitar o pé no acelerador.
- **AC2 (baixo):** comentários de código ainda citam "25 posts/24h" ([account-warmup](src/lib/account-warmup.ts) e correlatos); o valor atual da Meta é **50** (o código lê ao vivo, então não é bug — só documentação desatualizada).
- **AC3 (informativo):** `reconnectStatsByMode` ([account-connection-mode.ts:17](src/lib/account-connection-mode.ts#L17)) já calcula reconexão por modo — reaproveitar para o painel de saúde das metas §7.

---

## 9. O que NÃO fazer (anti-recomendações)

- **Não** construir um "anti-ban" novo do zero: os freios (warmup, tiered, first-post delay) já existem — ligá-los é a correção.
- **Não** trocar para API/bibliotecas não oficiais: a integração oficial não é o problema; sairia dela só pioraria.
- **Não** subir o limite diário "porque a Meta deixa até 50": o problema é volume/idade, não a quota.
- **Não** presumir que basta mexer na flag direct-connect: a causa é o regime de publicação (H1–H4), não o wrapper do app.
- **Não** reconectar em loop contas já restritas, nem deletar/migrar contas em massa, sem antes medir (Onda 0). Ver nota de memória "limpar-contas-restritas".
- **Não** aplicar migration/mudança em prod sem backup + rollback testado (ritual da Sessão 2).

---

## Apêndice A — Reprodução / medição (somente leitura, rodar em prod)

> Substituir `:org` pela organização. Tudo é `SELECT` — nenhuma escrita.

**A-1 — Default de warmup e quantas contas sem warmup:**
```sql
SELECT organization_id, default_warmup_profile, auto_enroll_loop_id FROM settings;
SELECT warmup_profile, count(*) FROM instagram_accounts GROUP BY 1 ORDER BY 2 DESC;
```

**A-2 — Para onde o auto-enroll aponta:**
```sql
SELECT l.id, l.name, l.daily_limit_per_account, l.min_interval_minutes, l.max_interval_minutes, l.tiered_limits
FROM settings s JOIN loops l ON l.id = s.auto_enroll_loop_id;
```

**A-3 — Limites reais de cada loop ativo:**
```sql
SELECT name, status, daily_limit_per_account, min_interval_minutes, max_interval_minutes,
       tiered_limits, tier1_daily_limit, first_post_delay_minutes, no_repeat
FROM loops WHERE status = 'ACTIVE' ORDER BY daily_limit_per_account DESC;
```

**A-4 — "Quantos posts até cair" por coorte (a métrica central do §1):**
```sql
WITH pub AS (
  SELECT instagram_account_id, count(*) AS posts
  FROM publication_jobs WHERE status = 'PUBLISHED' GROUP BY 1
)
SELECT a.status,
       a.warmup_profile,
       date_trunc('week', a.created_at) AS coorte,
       count(*)                         AS contas,
       round(avg(p.posts))              AS media_posts,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY p.posts) AS mediana_posts,
       round(avg(extract(epoch FROM (a.active_ended_at - a.active_started_at))/86400)::numeric,1) AS dias_ativa_media
FROM instagram_accounts a LEFT JOIN pub p ON p.instagram_account_id = a.id
WHERE a.status IN ('REAUTH_REQUIRED','ERROR')     -- contas que caíram
GROUP BY 1,2,3 ORDER BY coorte DESC;
```

**A-5 — Taxa de queda por Meta App (desempata H6: app único vs distribuído):**
```sql
SELECT coalesce(m.name,'(app central/oficial)') AS app,
       count(*) AS total,
       count(*) FILTER (WHERE a.status IN ('REAUTH_REQUIRED','ERROR')) AS caidas,
       round(100.0*count(*) FILTER (WHERE a.status IN ('REAUTH_REQUIRED','ERROR'))/count(*),1) AS pct_caidas
FROM instagram_accounts a LEFT JOIN meta_apps m ON m.id = a.meta_app_id
GROUP BY 1 ORDER BY pct_caidas DESC;
```

**A-6 — "Ver a diferença de uma para outra": queda por coorte de idade (o eixo real).** Rodar em cada instância (redegestor e instagestor). Se as duas mostrarem a mesma curva (nova cai, antiga sobrevive), fica provado que o eixo é idade/conteúdo e não o sistema:
```sql
WITH pub AS (SELECT instagram_account_id, count(*) AS posts
             FROM publication_jobs WHERE status='PUBLISHED' GROUP BY 1)
SELECT width_bucket(extract(day FROM now()-a.created_at), ARRAY[3,7,14,30,60]) AS faixa_idade_dias,
       count(*) AS contas,
       count(*) FILTER (WHERE a.status IN ('REAUTH_REQUIRED','ERROR')) AS caidas,
       round(100.0*count(*) FILTER (WHERE a.status IN ('REAUTH_REQUIRED','ERROR'))/count(*),1) AS pct_caidas,
       round(avg(p.posts)) AS media_posts
FROM instagram_accounts a LEFT JOIN pub p ON p.instagram_account_id=a.id
GROUP BY 1 ORDER BY 1;
```

**A-7 — Durabilidade antes × depois do ranking (H9), no redegestor.** Compara contas que eram **novas ao entrar no loop** (criadas ≤14 d antes do 1º post do loop), pelo ramo que pegaram nos primeiros posts. Boundary = 2026-12-04 (ajustar p/ a data real de **deploy** do redegestor).

*Critérios definidos ANTES de olhar (pré-registro):*
- **CONFIRMA H9:** coorte "depois" (04–10/12) com taxa de queda ≥ **2×** a coorte "antes", com idades de entrada semelhantes.
- **ENFRAQUECE H9:** taxas dentro de ~1,3× uma da outra → ranking não é o motor principal (volume/idade são).
- **INCONCLUSIVO:** < ~15 contas por coorte → ampliar janela ou aguardar mais dados. Confundidor: usar só até 10/12 evita a auto-matrícula (11/12).
```sql
WITH first_loop AS (   -- 1º post de loop de cada conta + total publicado
  SELECT j.instagram_account_id AS acc, min(j.published_at) AS first_post, count(*) AS posts
  FROM publication_jobs j JOIN campaigns c ON c.organization_id=j.organization_id AND c.id=j.campaign_id
  WHERE j.status='PUBLISHED' AND c.origin='LOOP' GROUP BY 1
)
SELECT CASE WHEN f.first_post < timestamptz '2026-12-04' THEN 'antes (sorteio)'
            WHEN f.first_post < timestamptz '2026-12-11' THEN 'depois (ranking, limpo)'
            ELSE 'depois 11/12+ (confundido)' END AS coorte,
       count(*) AS contas,
       count(*) FILTER (WHERE a.status IN ('REAUTH_REQUIRED','ERROR')) AS caidas,
       round(100.0*count(*) FILTER (WHERE a.status IN ('REAUTH_REQUIRED','ERROR'))/count(*),1) AS pct_caidas,
       round(avg(f.posts)) AS media_posts,
       round(avg(extract(epoch FROM (coalesce(a.active_ended_at,now())-f.first_post))/86400)::numeric,1) AS dias_ativa_media
FROM instagram_accounts a JOIN first_loop f ON f.acc=a.id
WHERE f.first_post >= a.created_at - interval '0 day'      -- 1º post após criar
  AND f.first_post <= a.created_at + interval '14 day'      -- era conta NOVA ao entrar
GROUP BY 1 ORDER BY 1;
```

**Probe local do regime (modelo das constantes reais; roda sem banco):**
`node` com o script usado para a tabela §5 (constantes de [account-warmup.ts:1-21](src/lib/account-warmup.ts#L1-L21) e [automation.ts:308-339](src/server/automation.ts#L308-L339)). Na Sessão 2 vira teste permanente: dado `warmup_profile=NULL`, `is_new_account=false`, loop 40/dia → `effectiveLoopLimits` devolve dailyLimit 40 e espaçamento mínimo (RED); com o freio ligado, devolve o ramp (GREEN).
