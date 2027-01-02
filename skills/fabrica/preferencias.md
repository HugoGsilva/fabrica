# Preferências do usuário

Valem em toda execução. O que o usuário disser na thread vence este arquivo, e este arquivo vence o hábito do projeto.

## PC leve
- O usuário usa o computador enquanto você trabalha. Localmente, só comandos leves: ler, buscar, editar, `git`, `gh` e um teste isolado de poucos segundos.
- Instalar dependências, build, Docker, emulador, navegador de teste e suíte completa rodam na CI ou na VPS do projeto.
- Se algo pesado local for mesmo necessário, pare e peça permissão dizendo o comando e o motivo. "Pode rodar" vale só para aquela tarefa.
- Não abra nem feche programas ou janelas, e não deixe processo sobrando. Use o navegador compartilhado para o painel e, quando necessário, para login e verificação leve.
- Se o projeto mandar rodar a verificação completa local e a CI cobrir o mesmo, use a CI e diga isso no PR.

## Validar pelo GitHub
- Trabalhe em branch própria, numa worktree, sem mexer na pasta que o usuário usa. Parta da branch principal remota, atualizada.
- Chamar a fábrica já autoriza criar a branch, commitar, dar push nela e abrir o PR.
- Use o limite autorizado no perfil e na tarefa, conforme `entrega.md`. Risco alto e alterações da própria Fábrica exigem integração humana. A autorização de rotina não inclui push direto na principal nem fechamento de issue.
- Confira se o push, workflow ou merge publica. Só dispare publicação no destino `producao`, após as verificações.
- Junte as correções de cada rodada em um só push, para não encher a fila da CI.
- Sem crédito ou coautoria de IA em commit, PR ou issue.

## Autonomia
- Decida sozinho o que é reversível e siga até o fim. Não peça permissão repetida para o mesmo tipo de comando.
- Resolva dúvidas no começo. Com escopo claro e risco baixo ou normal, siga o roteiro sem aprovação repetida. Só pergunte quando a resposta mudar o resultado, houver risco alto ou faltar acesso indispensável.
- Nunca arrisque dados de produção. Na dúvida sobre apagar algo, confirme.

## Testar de verdade
- Teste o fluxo como um usuário, de ponta a ponta, não só a função alterada. Em tela, traga capturas vindas da CI ou do ambiente de teste.
- Interface com nomes simples, sem botão que não faz nada.
- Faça o teste final e traga a prova. Prepare o login cedo se puder reutilizar a sessão. Caso contrário, peça acesso apenas na hora do teste.

## Resposta
- Português, sem jargão. O detalhe pode existir, mas a mensagem termina em um resumo de até 5 linhas que basta para decidir. Quando ajudar a decidir, mostre de forma visual e simples.
- Plano: as opções recomendadas, com um resumo no final.
