import { execFile } from "node:child_process";
import { join } from "node:path";
import { cabe } from "./fila.ts";
import { lerSeDer, mudar, prDaProva, todas, type Execucao } from "./registro.ts";
import { conversa, enviar } from "./t3.ts";

const MINUTO = 60_000, MES = 30 * 24 * 60 * MINUTO;
let proxima = 0;

type NoGitHub = { state: string; merged: boolean; mergeable: boolean | null; merge_commit_sha: string | null; head: { sha: string }; base: { ref: string; repo: { default_branch: string } } };
/** Undefined se o GitHub não respondeu. */
const lerPr = (repo: string, numero: number) => new Promise<NoGitHub | undefined>((pronto) => {
  const simulado = process.env["FABRICA_GH"], args = ["api", "--hostname", "github.com", `repos/${repo}/pulls/${numero}`];
  execFile(simulado ? process.execPath : "gh", simulado ? [simulado, ...args] : args, { timeout: 60_000, windowsHide: true }, (erro, saida) => {
    try {
      pronto(erro ? undefined : JSON.parse(saida));
    } catch {
      pronto(undefined);
    }
  });
});

type ComPr = { e: Execucao; repo: string; numero: number };
/** O PR da tarefa, se até onde a fábrica sabe ele não entrou. */
function semEntrar(e: Execucao | undefined): ComPr[] {
  const pr = e && !e.aceito ? prDaProva(e) : undefined;
  return pr?.repo ? [{ e: e!, repo: pr.repo, numero: pr.numero }] : [];
}

/** Anota o que o usuário fez com o PR no GitHub, e devolve o PR se ele continua aberto. O que entrou em outra branch ainda não está na principal. */
async function conferirPr({ e, repo, numero }: ComPr, feitos: string[]): Promise<NoGitHub | undefined> {
  const pr = await lerPr(repo, numero), fechado = pr?.state === "closed" && !pr.merged;
  if (!pr) {
    feitos.push(`${e.id}: o GitHub não disse como está o PR #${numero}`);
  } else if (pr.merged && pr.base.ref === pr.base.repo.default_branch) {
    mudar(e.id, (x) => { x.aceito ??= { pr: numero, commit: pr.merge_commit_sha ?? "", quando: Date.now(), porFora: true }; });
    feitos.push(`${e.id}: o PR #${numero} entrou`);
  } else if (fechado !== Boolean(e.recusado)) {
    mudar(e.id, (x) => { x.recusado = fechado; });
  }
  return pr?.state === "open" ? pr : undefined;
}

/** O usuário pode ter feito o merge por conta própria. Confere todo PR que segura outra tarefa na fila, mesmo de tarefa antiga ou que ainda anda. */
export async function destravarFila(agora = Date.now()): Promise<string[]> {
  const feitos: string[] = [], seguram = new Set(todas(agora - MES).flatMap((e) => (e.estado === "andando" && e.fila ? e.depois ?? [] : [])));
  await Promise.all([...seguram].flatMap((id) => semEntrar(lerSeDer(id))).map((x) => conferirPr(x, feitos)));
  return feitos;
}

const recado = (id: string, pr: number) => `Vigia da fábrica: outra mudança entrou na branch principal, e o PR #${pr}, da execução ${id}, ficou em conflito. Ela voltou a andar, e é sua. Junte a principal na branch dela, com merge, sem reescrever o que já foi enviado, e mantenha o que as duas mudanças queriam. Depois marque \`construir\` como \`feita\` e siga da etapa 3 de ${join(import.meta.dirname, "SKILL.md")} até encerrar como \`pronta\` de novo. O objetivo já está combinado: só pergunte ao usuário se as duas mudanças se contradizem. O PR já entrou ou foi fechado? Só encerre.`;

/** De cinco em cinco minutos, vê o que aconteceu com os PRs das tarefas encerradas. O pronto que ficou em conflito, porque outro entrou antes, volta a andar com quem o fez. */
export async function acompanharPrs(juntas: number, agora = Date.now()): Promise<string[]> {
  const feitos: string[] = [];
  if (agora < proxima) return feitos;
  proxima = agora + 5 * MINUTO;
  // Quem espera há mais tempo vem antes.
  for (const x of todas(agora - MES).filter((e) => e.estado !== "andando").sort((a, b) => (a.fim ?? 0) - (b.fim ?? 0)).flatMap(semEntrar)) {
    const { e: { id, estado, thread, conflito }, numero } = x, pr = await conferirPr(x, feitos);
    // O mesmo commit não volta duas vezes: se a IA não resolveu, insistir só gastaria o limite dela.
    if (estado !== "pronta" || !thread || pr?.mergeable !== false || pr.head.sha === conflito) continue;
    // Com a fila cheia, o PR quase pronto ficaria por último.
    if (!await cabe(todas(agora - MES), agora, juntas, 1)) continue;
    const c = await conversa(thread);
    if (!c || c.arquivada || c.pendentes || !["completed", "idle", "failed"].includes(c.status)) continue;
    if (!await enviar(thread, recado(id, numero))) continue;
    const voltou = mudar(id, (e) => {
      if (e.estado !== "pronta" || e.aceito) return false;
      Object.assign(e, { estado: "andando", fim: undefined, conflito: pr.head.sha });
      Object.assign(e.etapas.find((y) => y.nome === "construir")!, { estado: "andando", fim: undefined, nota: `O PR #${numero} ficou em conflito com a branch principal` });
      return true;
    });
    if (voltou) feitos.push(`${id}: o PR #${numero} ficou em conflito, e a tarefa voltou a andar`);
  }
  return feitos;
}
