# Preferências do usuário

Valem em toda execução. O que o usuário disser na thread vence este arquivo, e este arquivo vence o hábito do projeto.

## PC leve
- O usuário usa o computador enquanto você trabalha. Localmente, só comandos leves: ler, buscar, editar, `git`, `gh` e um teste isolado de poucos segundos.
- Instalar dependências, build, Docker, emulador, navegador de teste e suíte completa rodam na CI ou na VPS do projeto.
- Na VPS, que é dividida entre pessoas e tarefas, um trabalho pesado por vez: rode instalação, build, suíte e navegador com `vez`, que espera o outro terminar. Ler, editar e revisar seguem em paralelo.
- Se algo pesado local for mesmo necessário, pare e peça permissão dizendo o comando e o motivo. "Pode rodar" vale só para aquela tarefa.
- Não abra nem feche programas ou janelas, e não deixe processo sobrando. O painel da fábrica é a exceção.
- Se o projeto mandar rodar a verificação completa local e a CI cobrir o mesmo, use a CI e diga isso no PR.

## Validar pelo GitHub
- Trabalhe em branch própria, numa worktree, sem mexer na pasta que o usuário usa. Parta da branch principal remota, atualizada.
- Chamar a fábrica já autoriza criar a branch, commitar, dar push nela e abrir o PR.
- Merge, deploy, push na `main` e fechar issue precisam de ok. Ok para um não vale para outro. A única exceção é o comando `aceitar`, no projeto em que o usuário ligou o aceite automático.
- Antes de disparar um workflow à mão ou dar push, veja se ele faz deploy. Se fizer, não dispare.
- Junte as correções de cada rodada em um só push, para não encher a fila da CI.
- Sem crédito ou coautoria de IA em commit, PR ou issue.

## Autonomia
- Decida sozinho o que é reversível e siga até o fim. Não peça permissão repetida para o mesmo tipo de comando.
- Tire todas as dúvidas no começo, confirme o objetivo e só então trabalhe. Pergunta simples, com sugestão, e só quando a resposta muda o resultado. Se a tarefa vier de uma issue, registre nela o que foi decidido.
- Nunca arrisque dados de produção. Na dúvida sobre apagar algo, confirme.

## Testar de verdade
- Teste o fluxo como um usuário, de ponta a ponta, não só a função alterada. Em tela, traga capturas vindas da CI ou do ambiente de teste.
- No ambiente de teste, faça tudo sozinho, sem pedir conta nem login: crie a conta e os dados, com senha aleatória que não aparece em lugar nenhum, use o que mudou e apague só o que você criou.
- Antes de criar a conta, confirme que o endereço e o banco são de teste. Não deu para confirmar? Trate como produção.
- Em produção, nunca crie conta nem dado, e nunca entre para testar. Pagamento, e-mail e outros serviços externos, só em modo de teste.
- Interface com nomes simples, sem botão que não faz nada.
- O usuário faz o teste final. Diga quando já pode testar, onde e o que conferir, em passos curtos.

## Resposta
- Português, sem jargão. O detalhe pode existir, mas a mensagem termina em um resumo de até 5 linhas que basta para decidir. Quando ajudar a decidir, mostre de forma visual e simples.
- Plano: as opções recomendadas, com um resumo no final.
