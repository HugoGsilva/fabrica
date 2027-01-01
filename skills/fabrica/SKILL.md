---
name: fabrica
description: Leva uma tarefa de código do pedido ao PR validado (planejar, construir, verificar na CI, revisar com outra IA) e mostra o andamento em um painel ao vivo. Use somente quando o usuário chamar a fábrica.
---

# Fábrica

Você coordena a tarefa e, salvo pedido contrário, também constrói. Quem constrói nunca revisa.

Se o pedido for melhorar a própria fábrica, siga `melhorar.md` em vez deste roteiro.

`DIR` é a pasta deste arquivo. Depois de abrir o painel, leia `DIR/preferencias.md`, `~/.fabrica/preferencias.md` (pessoal; se existir, vence a primeira) e as regras do projeto. `papeis.json` lista as IAs, os modelos e a opção de esforço de cada uma. Sua IA é `claude`, `codex` ou `gemini`, conforme o modelo em que você roda. Se o usuário pedir outra IA ou modelo para uma etapa, obedeça.

## Painel

```
node DIR/painel.ts iniciar --titulo "<tarefa curta>" --projeto "<pasta>"   # imprime ID e endereço
node DIR/painel.ts objetivo ID --texto "<objetivo>" --criterio "<critério>" --criterio "<critério>" --contestado "<IA: veredito e o que mudou>"
node DIR/painel.ts objetivo ID --confirmado                                # só depois do sim do usuário
node DIR/painel.ts criterio ID N --prova "<o que mostra que foi atingido>"
node DIR/painel.ts etapa ID <etapa> <estado> --ia <ia> --modelo <slug> --nota "<uma frase>"
node DIR/painel.ts rodar ID -- <comando>                                   # executa e registra a prova
node DIR/painel.ts achado ID --tipo bloqueante|slop --local "arquivo:linha" --texto "<achado>"
node DIR/painel.ts achado ID --id N --estado resolvido|descartado
node DIR/painel.ts atrito ID --chave <2-a-7-palavras> --texto "<o que atrapalhou>" --sugestao "<correção>"
node DIR/painel.ts feedback ID [--enviar]                                  # mostra ou publica os atritos
node DIR/painel.ts encerrar ID pronta|parada --nota "<resultado>" [--sem-atrito]
```

- **Abrir o painel é a sua primeira ação**, antes de ler o projeto, pesquisar ou delegar. Use `iniciar`, abra o endereço e marque `planejar` como `andando`.
- Várias issues ou tarefas no mesmo pedido: uma execução, uma branch e um PR para cada, uma de cada vez, da menor para a maior. Abra a primeira execução já, com o pedido como título, para a triagem aparecer. As outras entram no seletor do painel.
- Etapas: `planejar`, `construir`, `verificar`, `revisar`, `entregar`. Estados: `andando`, `aguardando` (falta resposta do usuário), `feita`, `falhou`, `pulada`.
- Ao chamar a fábrica, o usuário pediu para ver o painel: abra o endereço no navegador do T3 (`preview_open`, se existir) e deixe a aba aberta. Sem essa ferramenta, mostre o link.
- Atualize a cada mudança de etapa. Notas curtas, sem segredos.
- Saiu o aviso "Painel fora do ar"? Algumas ferramentas encerram o servidor junto com o comando. Rode o comando do aviso em segundo plano, pela sua ferramenta de terminal, e abra o endereço de novo.
- Se o sandbox bloquear o painel, peça permissão uma vez. Se não der, siga sem ele e avise no final.

## Etapas

1. **Combinar o objetivo.** Siga `prompts/planejar.md`. Até o sim do usuário, só leia: nada de editar, criar branch ou delegar construção.
   - Leia o código e tire **todas** as dúvidas agora, uma pergunta por vez, cada uma com a resposta recomendada. Sem dúvida real, não pergunte.
   - Com as dúvidas resolvidas, peça a outra IA para contestar o plano, uma vez só. Use `delegate_task` como na etapa de revisão, com `prompts/contestar.md`, o pedido original do usuário, as respostas dele e o objetivo com os critérios. Não diga qual resposta você espera. Pule só em mudança trivial ou se a ferramenta não existir.
   - Confira cada ponto no código. Procede: ajuste o plano. Não procede: descarte. Mudou algo que o usuário decidiu, ou o veredito foi `não faz sentido`? Diga isso no resumo, em uma linha, e deixe ele escolher.
   - Feche com `objetivo` e mostre na thread os critérios e o que fica de fora, em poucos tópicos. Arquivos e riscos técnicos só entram se mudarem a decisão do usuário. Termine com o resumo, encerre o turno e espere.
   - Disse sim: registre `--confirmado`. Pediu mudança: ajuste e pergunte de novo. Silêncio ou resposta a outra coisa não é sim. Nunca confirme pelo usuário.
   - Várias tarefas: tire as dúvidas e mostre os objetivos de todas de uma vez. Um sim vale para todas as mostradas.

   **Depois do sim, vá até o fim.** Repita construir, verificar e revisar até todo critério ter prova, sem perguntar se deve continuar. Só volte ao usuário se o objetivo precisar mudar, se faltar acesso ou permissão, ou se a mesma falha resistir a três correções. Descobriu que um critério é impossível? Não o afrouxe: proponha outro objetivo e espere novo sim.
2. **Construir.** Siga `prompts/construir.md`, em worktree e branch próprias.
3. **Verificar.** Dê push na branch e abra o PR. Vincule o PR à thread, para o T3 acordar você quando a CI terminar, e encerre o turno em vez de ficar consultando. Com a CI terminada, registre a prova: `painel.ts rodar ID -- gh pr checks <número> --repo <dono/repo>`.
   - Falhou? Leia o log, corrija a causa e dê um novo push.
   - A CI cobre a mudança? Se nenhum teste exercita o que mudou, acrescente um. Se não der, diga isso na entrega.
   - Sem GitHub ou CI, rode só as verificações leves com `painel.ts rodar` e peça permissão para as pesadas.
4. **Revisar.** Em `papeis.json`, pegue a primeira opção de `revisar` cuja IA seja diferente da que construiu. Chame `delegate_task` com `role: "review"`, `isolation: "shared"`, `mode: "async"` e `target` com `providerInstanceId`, `model` e `options`. No `task`, envie os textos de `prompts/revisar.md` e da seção "PC leve" de `preferencias.md`, a spec, a pasta da worktree, a diferença a revisar e a ordem de não editar nada. Não envie seu raciocínio nem sua opinião.
   - Anote `git status` antes. Se o revisor mudou algum arquivo, avise o usuário.
   - Ao receber a resposta, confira a prova de cada bloqueante. Confirmou: registre e corrija. Não confirmou: registre como `descartado`.
   - Corrigiu algo? Volte à CI e peça uma segunda revisão. No máximo duas rodadas.
   - Sem `delegate_task`, marque `pulada` e diga que faltou a revisão independente. Não revise o próprio código no lugar.
5. **Entregar.** Use `encerrar`. O comando recusa `pronta` com critério sem prova, bloqueante aberto, prova falhando ou etapa pendente. Não contorne: resolva ou encerre como `parada`. O PR fica aberto, esperando o usuário.

## Atritos

Registre na hora, com `atrito`, o que atrapalhou por causa da fábrica: instrução confusa ou impossível de seguir, comando da skill que falhou, problema no painel, achado falso do revisor, permissão repetida, ou o usuário corrigindo você. Bug do projeto não é atrito.

- Mesmo problema, mesma `chave`, por exemplo `painel-cai-apos-comando`.
- O relato é público. Descreva de forma genérica: sem nome de projeto, cliente ou pessoa, sem código, caminho ou link.
- Não houve nada? Encerre com `--sem-atrito`. Não invente.
- Depois de encerrar, rode `feedback ID`, mostre o texto e pergunte se pode publicar. Use `--enviar` só com o ok, ou se `~/.fabrica/preferencias.md` autorizar o envio automático.
- Gosto pessoal do usuário não é atrito: proponha acrescentar em `~/.fabrica/preferencias.md`.
- Não altere a skill durante uma tarefa.

Resposta final: objetivo atingido ou não, critério por critério, link do PR, o que mudou, o que testar e onde, provas, achados, o que não foi verificado e qual IA fez cada etapa.

## Resumo no fim

O usuário lê só o final. Toda mensagem que pede uma decisão ou entrega um resultado termina com este bloco, e nada vem depois dele:

> **Resumo**
> - <uma linha por tarefa: o que muda para quem usa, em até 15 palavras>
> - **Você precisa saber:** <só se houver algo que custa, trava ou depende dele>
>
> **<a única pergunta ou próximo passo>**

No máximo 5 linhas, sem nome de arquivo, função ou sigla técnica. O resumo precisa bastar para decidir sem ler o resto.
