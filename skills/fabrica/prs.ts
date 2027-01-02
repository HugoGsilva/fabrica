import { execFile } from "node:child_process";
import { join } from "node:path";
import { cabe } from "./fila.ts";
import { mudar, prDaProva, todas, type Registro } from "./registro.ts";
import { conversa, enviar } from "./t3.ts";

const MINUTO = 60_000, MES = 30 * 24 * 60 * MINUTO;
let proxima = 0;

type NoGitHub = { state: string; mergeable: string; headRefOid: string; mergeCommit: { oid: string } | null };
/** Undefined se o GitHub não respondeu. */
const lerPr = (repo: string, numero: number) => new Promise<NoGitHub | undefined>((pronto) => {
  const simulado = process.env["FABRICA_GH"], args = ["pr", "view", String(numero), "--repo", repo, "--json", "state,mergeable,headRefOid,mergeCommit"];
  execFile(simulado ? process.execPath : "gh", simulado ? [simulado, ...args] : args, { timeout: 60_000, windowsHide: true }, (erro, saida) => {
    try {
      pronto(erro ? undefined : JSON.parse(saida));
    } catch {
      pronto(undefined);
    }
  });
});

type Encerrada = { e: Registro; repo: string; numero: number };
/** As tarefas encerradas cujo PR, até onde a fábrica sabe, não entrou. Da que espera há mais tempo para a mais nova. */
const semEntrar = (agora: number): Encerrada[] => todas(agora - MES).flatMap((e) => {
  const pr = e.estado !== "andando" && !e.aceito ? prDaProva(e) : undefined;
  return pr?.repo ? [{ e, repo: pr.repo, numero: pr.numero }] : [];
}).sort((a, b) => (a.e.fim ?? 0) - (b.e.fim ?? 0));

/** Anota o que o usuário fez com o PR no GitHub, e devolve o PR se ele continua aberto. */
async function conferirPr({ e, repo, numero }: Encerrada, feitos: string[]): Promise<NoGitHub | undefined> {
  const pr = await lerPr(repo, numero);
  if (!pr) {
    feitos.push(`${e.id}: o GitHub não disse como está o PR #${numero}`);
  } else if (pr.state === "MERGED") {
    mudar(e.id, (x) => { x.aceito ??= { pr: numero, commit: pr.mergeCommit?.oid ?? "", quando: Date.now(), porFora: true }; });
    feitos.push(`${e.id}: o PR #${numero} entrou`);
  } else if ((pr.state === "CLOSED") !== Boolean(e.recusado)) {
    mudar(e.id, (x) => { x.recusado = pr.state === "CLOSED"; });
  }
  return pr?.state === "OPEN" ? pr : undefined;
}

/** O usuário pode ter feito o merge por conta própria. Confere só os PRs que seguram outra tarefa na fila. */
export async function destravarFila(agora = Date.now()): Promise<string[]> {
  const feitos: string[] = [], seguram = new Set(todas(agora - MES).flatMap((e) => (e.estado === "andando" && e.fila ? e.depois ?? [] : [])));
  for (const x of semEntrar(agora)) if (seguram.has(x.e.id)) await conferirPr(x, feitos);
  return feitos;
}

const recado = (id: string, pr: number) => `Vigia da fábrica: outra mudança entrou na branch principal, e o PR #${pr}, da execução ${id}, ficou em conflito. Ela voltou a andar, e é sua. Junte a principal na branch dela, com merge, sem reescrever o que já foi enviado, e mantenha o que as duas mudanças queriam. Depois marque \`construir\` como \`feita\` e siga da etapa 3 de ${join(import.meta.dirname, "SKILL.md")} até encerrar como \`pronta\` de novo. O objetivo já está combinado: só pergunte ao usuário se as duas mudanças se contradizem. O PR já entrou ou foi fechado? Só encerre.`;

/** De cinco em cinco minutos, vê o que aconteceu com os PRs das tarefas encerradas. O pronto que ficou em conflito, porque outro entrou antes, volta a andar com quem o fez. */
export async function acompanharPrs(juntas: number, agora = Date.now()): Promise<string[]> {
  const feitos: string[] = [];
  if (agora < proxima) return feitos;
  proxima = agora + 5 * MINUTO;
  for (const x of semEntrar(agora)) {
    const { e: { id, estado, thread, conflito }, numero } = x, pr = await conferirPr(x, feitos);
    // O mesmo commit não volta duas vezes: se a IA não resolveu, insistir só gastaria o limite dela.
    if (estado !== "pronta" || !thread || pr?.mergeable !== "CONFLICTING" || pr.headRefOid === conflito) continue;
    // Cabe uma além do limite. Com a fila cheia, o PR quase pronto ficaria por último.
    if (!await cabe(todas(agora - MES), agora, juntas + 1)) continue;
    const c = await conversa(thread);
    if (!c || c.arquivada || c.pendentes || !["completed", "idle", "failed"].includes(c.status)) continue;
    if (!await enviar(thread, recado(id, numero))) continue;
    const voltou = mudar(id, (e) => {
      if (e.estado !== "pronta" || e.aceito) return false;
      Object.assign(e, { estado: "andando", fim: undefined, conflito: pr.headRefOid });
      Object.assign(e.etapas.find((y) => y.nome === "construir")!, { estado: "andando", fim: undefined, nota: `O PR #${numero} ficou em conflito com a branch principal` });
      return true;
    });
    if (voltou) feitos.push(`${id}: o PR #${numero} ficou em conflito, e a tarefa voltou a andar`);
  }
  return feitos;
}
