# Fábrica

Skill que leva uma tarefa de código do pedido ao PR validado: planejar, construir, verificar na CI, revisar com outra IA e entregar. O andamento aparece em um painel ao vivo, no navegador.

Feita para o T3 Code, com Claude Code, Codex e Antigravity. Inspirada no conceito de software factory de [@poteto](https://x.com/poteto).

## Instalar

Precisa de Node 24 ou mais novo e do `gh` autenticado.

```
git clone https://github.com/HugoGsilva/fabrica.git
cd fabrica
node instalar.ts
```

Copia a skill para as pastas das três IAs. No T3 Code, reinicie a sessão do agente e chame:

```
$fabrica <sua tarefa>
```

## Ajustar

- `skills/fabrica/papeis.json`: qual IA e modelo faz cada etapa.
- `skills/fabrica/preferencias.md`: o padrão de trabalho de todos.
- `~/.fabrica/preferencias.md`: as suas preferências, só na sua máquina. Vencem o padrão.

Chamar a fábrica autoriza criar branch, commitar, dar push nela e abrir PR. Merge e deploy sempre esperam o seu ok.

## Como ela melhora

1. Durante o uso, a IA anota o que atrapalhou por causa da skill.
2. No fim, mostra o relato sem dados do projeto e pergunta se pode publicar como issue aqui. Problema repetido vira comentário na mesma issue.
3. O mantenedor roda `$fabrica melhore a fábrica`, que transforma os relatos em PRs com teste.
4. Uma pessoa aprova cada PR. A skill nunca se altera sozinha.

Testes: `npm test`. Licença: [MIT](LICENSE).
