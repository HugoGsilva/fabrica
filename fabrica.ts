import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

type Escolha = { ia: string; modelo: string; esforco: string };
type Papel = { prompt: string; revisao?: boolean; opcoes: Escolha[] };
export type Config = {
  ias: Record<string, { provider: string; opcaoEsforco: string }>;
  papeis: Record<string, Papel>;
};
export type Pedido = { papel: string; ia?: string; modelo?: string; esforco?: string; autor?: string };

const raiz = import.meta.dirname;
const AJUDA = `Uso: node fabrica.ts <papel> <pasta-do-projeto> --tarefa <arquivo> [opções]

  --ia <nome>        claude, codex ou gemini. Sem isso, usa a primeira opção do papel.
  --modelo <slug>    Troca o modelo. Exige --ia.
  --esforco <nivel>  Troca o esforço.
  --motivo <texto>   Por que fugiu do padrão. Fica no registro.csv.
  --autor <ia>       Quem construiu. Obrigatório para revisar.
  --base <ref>       Cria uma worktree a partir desta branch ou commit.
  --branch <nome>    Nome da branch da nova worktree.
  --iniciar          Inicia a thread. Sem isso, só mostra o que seria feito.`;

function exigir<T>(valor: T | undefined, mensagem: string): T {
  if (valor === undefined) throw new Error(mensagem);
  return valor;
}

export function escolher(config: Config, pedido: Pedido): Escolha {
  const nomes = (o: object) => Object.keys(o).join(", ");
  const papel = exigir(config.papeis[pedido.papel], `Papel desconhecido: ${pedido.papel}. Use: ${nomes(config.papeis)}`);
  for (const ia of [pedido.ia, pedido.autor]) {
    if (ia !== undefined && !config.ias[ia]) throw new Error(`IA desconhecida: ${ia}. Use: ${nomes(config.ias)}`);
  }
  if (pedido.modelo && !pedido.ia) throw new Error("--modelo exige --ia.");
  if (papel.revisao) {
    const autor = exigir(pedido.autor, "Para revisar, informe --autor com a IA que construiu.");
    if (pedido.ia === autor) throw new Error(`${autor} construiu, então a revisão precisa ser de outra IA.`);
  }

  const opcao = exigir(
    papel.opcoes.find((o) => (pedido.ia ? o.ia === pedido.ia : !papel.revisao || o.ia !== pedido.autor)),
    `Nenhuma opção para ${pedido.papel} com essa IA em papeis.json.`,
  );
  return { ia: opcao.ia, modelo: pedido.modelo ?? opcao.modelo, esforco: pedido.esforco ?? opcao.esforco };
}

export function argumentos(config: Config, escolha: Escolha, projeto: string, base?: string, branch?: string): string[] {
  if (branch && !base) throw new Error("--branch exige --base.");
  const ia = exigir(config.ias[escolha.ia], `IA desconhecida: ${escolha.ia}`);
  return [
    "thread", "start", projeto, "-",
    "--provider", ia.provider,
    "--model", escolha.modelo,
    "--option", `${ia.opcaoEsforco}=${escolha.esforco}`,
    ...(base ? ["--worktree", base] : []),
    ...(branch ? ["--branch", branch] : []),
  ];
}

/** O t3 é um .cmd, e o cmd.exe interpreta estes caracteres mesmo entre aspas. */
export function citar(arg: string): string {
  if (/["%!&|<>^\r\n]/.test(arg)) throw new Error(`Caractere não permitido no argumento: ${arg}`);
  return `"${arg}"`;
}

function principal(): void {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      tarefa: { type: "string" }, ia: { type: "string" }, modelo: { type: "string" }, esforco: { type: "string" },
      motivo: { type: "string" }, autor: { type: "string" }, base: { type: "string" }, branch: { type: "string" },
      iniciar: { type: "boolean" }, help: { type: "boolean", short: "h" },
    },
  });
  const [papel, pasta] = positionals;
  if (v.help || !papel || !pasta || !v.tarefa) {
    console.log(AJUDA);
    process.exitCode = v.help ? 0 : 1;
    return;
  }

  const config: Config = JSON.parse(readFileSync(join(raiz, "skills", "fabrica", "papeis.json"), "utf8"));
  const escolha = escolher(config, { papel, ia: v.ia, modelo: v.modelo, esforco: v.esforco, autor: v.autor });
  const projeto = resolve(pasta);
  if (!existsSync(projeto)) throw new Error(`Pasta não encontrada: ${projeto}`);
  const args = argumentos(config, escolha, projeto, v.base, v.branch);
  const instrucoes = readFileSync(join(raiz, "skills", "fabrica", "prompts", exigir(config.papeis[papel], papel).prompt), "utf8");
  const tarefa = readFileSync(v.tarefa, "utf8").trim();
  if (!tarefa) throw new Error("O arquivo da tarefa está vazio.");
  const comando = args.map(citar).join(" ");

  console.log(`${papel}: ${escolha.ia} / ${escolha.modelo} / esforço ${escolha.esforco}`);
  if (!v.iniciar) {
    console.log(`Simulação, nada foi iniciado. Comando:\n  t3 ${comando}`);
    return;
  }

  const t3 = join(homedir(), ".t3", "bin", "t3.cmd");
  const r = spawnSync("cmd.exe", ["/d", "/s", "/c", `"${citar(t3)} ${comando}"`], {
    input: `${instrucoes}\n# Tarefa\n\n${tarefa}\n`,
    stdio: ["pipe", "inherit", "inherit"],
    windowsVerbatimArguments: true,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    process.exitCode = r.status ?? 1;
    return;
  }
  const registro = join(raiz, "registro.csv");
  if (!existsSync(registro)) appendFileSync(registro, "data,papel,ia,modelo,esforco,motivo\n");
  const linha = [new Date().toISOString(), papel, escolha.ia, escolha.modelo, escolha.esforco, v.motivo ?? "padrão"];
  appendFileSync(registro, `${linha.map((c) => `"${c.replaceAll('"', '""')}"`).join(",")}\n`);
}

if (import.meta.main) {
  try {
    principal();
  } catch (erro) {
    console.error(erro instanceof Error ? erro.message : erro);
    process.exitCode = 1;
  }
}
