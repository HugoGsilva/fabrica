# Fábrica

Skill que planeja, constrói, testa o fluxo final e revisa com outra IA. A entrega vai até o limite autorizado para cada projeto. O andamento aparece em um painel ao vivo, no navegador.

Feita para o T3 Code, com Claude Code, Codex, Antigravity e, de reserva, Grok Build. Funciona em Windows, Linux e macOS, com as IAs que você tiver ligadas. Inspirada no conceito de software factory de [@poteto](https://x.com/poteto).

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

## Como ela decide

| Risco | Exemplo | Quem trabalha | Você |
|---|---|---|---|
| Baixo | texto, espaçamento | modelo econômico constrói, outra IA revisa | acompanha |
| Normal | bug, tela nova | uma IA contesta o plano, outra revisa | decide só o que estiver em aberto |
| Alto | login, pagamento, migração | contestação e duas IAs revisando | confirma o objetivo e decide a integração |

A IA declara o risco, mas o painel mede a mudança real e sobe o nível quando ela é maior ou mexe em área sensível. Quem constrói nunca revisa. A revisão acontece enquanto a CI roda, e a última correção também é relida por outra IA. Se uma correção não resolve, outra IA tenta antes de chamar você.

## Teste final e entrega

A IA faz o teste final e registra o resultado. Se precisar de login e puder reutilizar o navegador, abre a página no começo para você entrar enquanto o desenvolvimento continua. Se a sessão ainda não puder ser usada, a IA pede acesso só na hora do teste. A sessão fica no navegador.

Chamar a Fábrica autoriza criar branch, commitar, dar push nela e abrir o PR. **Por padrão, o PR fica aberto.** Em mudanças reversíveis de risco baixo ou normal, você pode autorizar uma vez por projeto o merge ou o merge com publicação. Se integrar já dispara deploy, é preciso autorizar os dois. “Só PR”, “sem merge” e “sem deploy” sempre prevalecem.

O painel confere a base, o commit, a CI obrigatória, a revisão independente e as provas antes de liberar a integração. A IA usa esse commit para o merge e confere o resultado no GitHub. Quando houver publicação autorizada, verifica a versão no ar, testa o fluxo e acompanha os erros antes de encerrar.

## Ajustar

- `~/.fabrica/papeis.json`: cópia sua de `skills/fabrica/papeis.json`, com a IA, o modelo e a força de cada papel. Se existir, substitui o padrão.
- `~/.fabrica/projetos/` guarda ambientes, endereço público do login e autorização de entrega. Veja [como configurar e revogar](skills/fabrica/entrega.md).
- `skills/fabrica/preferencias.md`: o padrão de trabalho de todos.
- `~/.fabrica/preferencias.md`: as suas preferências, só na sua máquina. Vencem o padrão.

## Como ela melhora

1. Durante o uso, a IA anota o que atrapalhou por causa da skill.
2. Os relatos ficam locais. Com autorização, a IA publica uma issue sem dados do projeto. Problema repetido vira comentário na mesma issue.
3. O mantenedor roda `$fabrica melhore a fábrica`, que transforma os relatos em PRs com teste.
4. Só uma pessoa pode aprovar e integrar mudanças da própria Fábrica no GitHub. A autorização de rotina nunca vale aqui.

`node painel.ts medir --piloto`, na pasta da skill, mostra as dez tarefas mais recentes com o novo registro de pausas. Inclui tempo e motivos das esperas, pedidos de aprovação repetidos, testes repassados ao usuário e defeitos que escaparam. Sem `--piloto`, inclui o histórico anterior.

Testes: `npm test`. Licença: [MIT](LICENSE).
