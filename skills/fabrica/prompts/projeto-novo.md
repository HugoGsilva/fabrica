# Projeto que ainda não existe

Siga junto com o `SKILL.md`. O que muda é o começo: não há código para ler, e a primeira tarefa decide como todas as outras vão trabalhar.

## Combinar

- Abra com `iniciar --projeto` na pasta onde ele vai ficar, ao lado dos outros projetos. Até o sim, não crie pasta, repositório nem conta em lugar nenhum.
- Divida em tarefas. A primeira é a **base**: o caminho principal do produto, de ponta a ponta, e nada além dele. Caminho principal é o que já vale a pena usar sozinho. Cada função a mais é outra tarefa, com PR próprio.
- Dúvidas que só aparecem aqui, e só se o pedido não responder: para quem é, o que precisa ficar guardado e onde, se depende de conta ou serviço pago, e onde vai ficar no ar.
- O usuário não disse? Repositório privado na conta dele, TypeScript, Docker, poucas dependências, sem banco e sem login enquanto der para viver sem. Escreva no objetivo o que você escolheu.

## Depois do sim

1. Na pasta dos projetos, crie o repositório já com a branch principal: `gh repo create <dono>/<nome> --private --add-readme --clone`. Registre-o no T3: `t3 project add "<pasta>" --title "<nome>"`.
2. Grave o perfil com `painel.ts projeto "<pasta>" --ambiente "<como subir e testar>"`. O `--aceitar` só entra se o usuário deixou.
3. `fila <base>` e `fila <outras> --depois <base>`: elas abrem sozinhas quando a base entrar. É uma tarefa só? Siga nesta conversa.

## O que a base entrega

- O caminho principal provado de dois jeitos: a regra por testes rápidos, e o caminho inteiro no navegador, em tamanho de celular e de computador.
- **A CI**, que é a prova de tudo que vem depois. Em cada PR e na branch principal: tipos, testes, build e navegador contra a própria imagem Docker. Que leve poucos minutos, cancele a rodada antiga do mesmo PR (`concurrency`) e guarde as capturas do navegador como artefato.
- Um `Dockerfile` que sobe com um comando e responde a uma checagem de saúde.
- `AGENTS.md` curto: o que é, como rodar, onde fica cada coisa e **onde entra a próxima função**, para duas tarefas juntas não mexerem no mesmo trecho.
- Na entrega, diga o que o usuário liga uma vez na plataforma dele para a branch principal ir ao ar a cada merge: repositório, tipo de build e porta. Não peça a chave dessa plataforma.
- Não há comportamento anterior para um teste pegar: encerre com `--sem-teste "projeto novo"`.
