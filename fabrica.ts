import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { escolher, lerConfig, type Config, type Escolha } from "./skills/fabrica/equipe.ts";

const raiz = import.meta.dirname;
const AJUDA = `Uso: node fabrica.ts <papel> <pasta-do-projeto> --tarefa <arquivo> [opções]

  --ia <nome>        claude, codex, gemini ou grok. Sem isso, usa a primeira opção do papel.
  --modelo <slug>    Troca o modelo. Exige --ia.
  --esforco <nivel>  Troca o esforço.
  --motivo <texto>   Por que fugiu do padrão. Fica no registro.csv.
  --autor <ia>       Quem fez o trabalho. Obrigatório para revisar e contestar.
  --base <ref>       Cria uma worktree a partir desta branch ou commit.
  --branch <nome>    Nome da branch da nova worktree.
  --iniciar          Inicia a thread. Sem isso, só mostra o que seria feito.`;

function exigir<T>(valor: T | undefined, mensagem: string): T {
  if (valor === undefined) throw new Error(mensagem);
  return valor;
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

  const config = lerConfig(join(homedir(), ".fabrica"));
  if (config.papeis[papel]?.outraIa && papel !== "construir" && !v.autor) throw new Error(`Para ${papel}, informe --autor com a IA que fez o trabalho.`);
  const escolha = escolher(config, { papel, ia: v.ia, modelo: v.modelo, esforco: v.esforco, impedidas: v.autor ? [v.autor] : [] });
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

  const windows = process.platform === "win32";
  const t3 = join(homedir(), ".t3", "bin", windows ? "t3.cmd" : "t3");
  const entrada = { input: `${instrucoes}\n# Tarefa\n\n${tarefa}\n`, stdio: ["pipe", "inherit", "inherit"] as ["pipe", "inherit", "inherit"] };
  const r = windows
    ? spawnSync("cmd.exe", ["/d", "/s", "/c", `"${citar(t3)} ${comando}"`], { ...entrada, windowsVerbatimArguments: true })
    : spawnSync(t3, args, entrada);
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

// O Node 22 não tem import.meta.main, e sem isto o comando sairia calado, sem fazer nada.
if (import.meta.main ?? (process.argv[1] !== undefined && realpathSync(process.argv[1]) === import.meta.filename)) {
  try {
    principal();
  } catch (erro) {
    console.error(erro instanceof Error ? erro.message : erro);
    process.exitCode = 1;
  }
}
