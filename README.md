# Fábrica

Skill que leva uma tarefa de código do pedido ao PR validado: refinar o pedido, planejar, construir, verificar na CI, revisar com outra IA e entregar. O andamento de todas as tarefas aparece em um quadro ao vivo, no navegador.

Feita para o T3 Code, com Claude Code, Codex, Antigravity e, de reserva, Grok Build. Funciona em Windows, Linux e macOS, com as IAs que você tiver ligadas. Inspirada no conceito de software factory de [@poteto](https://x.com/poteto).

## Instalar

Precisa de Node 22.18 ou mais novo e do `gh` autenticado.

```
git clone https://github.com/HugoGsilva/fabrica.git
cd fabrica
node instalar.ts
```

Copia a skill para as pastas das três IAs. No T3 Code, reinicie a sessão do agente e chame:

```
$fabrica <sua tarefa>
```

## Quem faz o quê

O seu texto nunca vai cru para quem constrói. Cada função tem o próprio agente, instruções e força, em `skills/fabrica/papeis.json`.

| Função | O que faz |
|---|---|
| Refinar | pesquisa no código, organiza o pedido e aponta as dúvidas |
| Contestar | procura erro no plano antes de alguém construir |
| Construir | escreve o código e os testes |
| Testar | usa o app como um usuário novo, no ambiente de teste |
| Revisar | procura falhas na mudança. Nunca é a IA que construiu |

Quem contesta e quem revisa também recebem o seu texto original, para notar se o refino mudou o sentido.

## Como ela decide

| Risco | Exemplo | Quem trabalha | Você |
|---|---|---|---|
| Baixo | texto, espaçamento | modelo econômico constrói, outra IA revisa | testa |
| Normal | bug, tela nova | uma IA contesta o plano, outra revisa | confirma o objetivo e testa |
| Alto | login, pagamento, migração | contestação e duas IAs revisando | confirma, testa e aprova |

A IA declara o risco, mas o painel mede a mudança real e sobe o nível quando ela é maior ou mexe em área sensível. Quem constrói nunca revisa. A revisão acontece enquanto a CI roda, e a última correção também é relida por outra IA. Se uma correção não resolve, outra IA tenta antes de chamar você.

## Muitas tarefas de uma vez

Escreva todas no mesmo pedido. A fábrica planeja tudo em uma conversa, pede um sim só e põe as tarefas na fila. Cada uma anda na própria conversa e na própria cópia do código. Elas são divididas entre as suas assinaturas, e a que está perto do limite não começa nenhuma. Quando uma termina, a próxima começa. A que só espera a CI não segura a vaga, e a que precisa de outra pronta espera o PR dela entrar. Se um PR pronto entrar em conflito porque outro entrou antes, quem o fez resolve e o deixa pronto de novo.

Serve também para criar um projeto do zero: a primeira tarefa entrega o caminho principal, a CI e o Docker, e cada função a mais vira uma tarefa que começa quando a base entra.

A máquina leva três tarefas juntas. Para mudar, escreva em `~/.fabrica/painel.json`: `{ "juntas": 5 }`. Instalação, build e testes pesados continuam um por vez, para não travar a máquina.

## Se uma IA cair

Limite, login ou erro: a fábrica tira essa IA da tarefa e chama a próxima, avisando você. As marcadas com `reserva` em `papeis.json` só entram quando as principais caem, para dar outro olhar na revisão ou para levar outra tarefa da fila. Se não sobrar ninguém que possa revisar, o PR fica aberto esperando você.

Antes de chamar uma IA, a fábrica olha no T3 quanto resta da assinatura dela. Quem está quase no fim, ou caiu na última hora em qualquer tarefa, fica para depois.

A IA que coordena a conversa não consegue trocar a si mesma. Quem faz isso é o vigia, na máquina que fica ligada:

```
node instalar.ts --central
```

Isso liga o painel e o vigia como um serviço do Linux. A cada minuto, ele olha as conversas das tarefas abertas. Se a IA que coordena cair, ele põe outra no lugar, na mesma conversa, e manda seguir. Se uma tarefa ficar parada sem esperar nada, ele manda um lembrete. Ele não confirma objetivo, não responde por você e não mexe em conversa que você interrompeu.

Sem o vigia, escolha outra IA no seletor de modelo do T3, na mesma conversa, e escreva "continue".

## O quadro

Mostra todas as tarefas da máquina: o que está sendo planejado, construído e provado, o que precisa de você e o que já foi entregue. Mostra também em que cada IA trabalha e quanto resta da assinatura dela. Clicar em uma tarefa abre o plano, os critérios e as provas. As capturas do teste aparecem no próprio cartão. Elas ficam nesta máquina até a tarefa passar um mês sem novidade.

O endereço é `http://127.0.0.1:4870`, só na própria máquina. Para abrir de outro aparelho, use uma rede privada, como o Tailscale: `tailscale serve --bg --https=8444 http://127.0.0.1:4870`. Depois escreva o endereço em `~/.fabrica/painel.json`:

```
{ "enderecos": ["maquina.sua-rede.ts.net:8444"], "juntas": 3 }
```

Quem alcança esse endereço lê os títulos e os objetivos das tarefas. Não o publique na internet.

Para responder, o cartão leva à conversa no T3 ou ao PR. Com o painel em um Linux e o Tailscale, dá para responder no próprio cartão: "Pode fazer" é o seu sim ao objetivo, e "Aceitar o PR" faz o merge. Cada um pede dois toques. Diga em `painel.json` quem pode, com o login do Tailscale de cada pessoa:

```
{ "enderecos": ["maquina.sua-rede.ts.net:8444"], "pessoas": ["voce@exemplo.com"], "juntas": 3 }
```

Quem confirma a pessoa é o Tailscale, e um pedido que sai da própria máquina não vale: nenhuma IA aperta o botão por você. O merge passa pelas mesmas conferências do aceite automático, menos o limite de risco, porque quem decide é você.

## Ajustar

- `~/.fabrica/papeis.json`: cópia sua de `skills/fabrica/papeis.json`, com a IA, o modelo e a força de cada papel. Se existir, substitui o padrão.
- `~/.fabrica/projetos/`: o que existe para testar em cada projeto (VPS, Mac, endereço de teste). A skill pergunta uma vez e guarda. Tudo opcional, sem senhas.
- `skills/fabrica/preferencias.md`: o padrão de trabalho de todos.
- `~/.fabrica/preferencias.md`: as suas preferências, só na sua máquina. Vencem o padrão.

Chamar a fábrica autoriza criar branch, commitar, dar push nela e abrir PR. Merge e deploy esperam o seu ok, a menos que você ligue o aceite automático no projeto, até o risco baixo ou normal: `node skills/fabrica/painel.ts projeto "<pasta>" --aceitar normal`. Com ele ligado, a fábrica só faz o merge com a CI verde no commit exato, o último commit revisado por outra IA e todo critério com prova. Risco alto sempre espera você. Se o merge publica em produção, ela publica sozinha. Para desligar, `--aceitar nao`.

Se o projeto tiver um ambiente de teste, ela sobe a mudança nele, cria a própria conta, testa e apaga o que criou. Em produção, nunca cria conta nem dado.

## Como ela melhora

1. Durante o uso, a IA anota o que atrapalhou por causa da skill.
2. No fim, mostra o relato sem dados do projeto e pergunta se pode publicar como issue aqui. Problema repetido vira comentário na mesma issue.
3. O mantenedor roda `$fabrica melhore a fábrica`, que transforma os relatos em PRs com teste.
4. Uma pessoa aprova cada PR. A skill nunca se altera sozinha.

`node painel.ts medir`, na pasta da skill, mostra quantas vezes ela esperou você, o que a revisão barrou e o que escapou.

Testes: `npm test`. Licença: [MIT](LICENSE).
