import { execFile } from "node:child_process";
import { join } from "node:path";
import { andando } from "./fila.ts";
import { mudar, prDaProva, todas } from "./registro.ts";
import { conversa, enviar } from "./t3.ts";

const MINUTO = 60_000, MES = 30 * 24 * 60 * MINUTO;
let proxima = 0;

/** Os PRs abertos que não juntam mais com a branch principal. Sem resposta do GitHub, nenhum. */
const emConflito = (repo: string) => new Promise<number[]>((pronto) => {
  const simulado = process.env["FABRICA_GH"], args = ["pr", "list", "--repo", repo, "--state", "open", "--limit", "100", "--json", "number,mergeable"];
  execFile(simulado ? process.execPath : "gh", simulado ? [simulado, ...args] : args, { timeout: 60_000, windowsHide: true }, (erro, saida) => {
    try {
      pronto(erro ? [] : (JSON.parse(saida) as { number: number; mergeable: string }[]).filter((p) => p.mergeable === "CONFLICTING").map((p) => p.number));
    } catch {
      pronto([]);
    }
  });
});

const recado = (id: string, pr: number) => `Vigia da fábrica: outra mudança entrou na branch principal, e o PR #${pr}, da execução ${id}, ficou em conflito. Ela voltou a andar, e é sua. Junte a principal na branch dela, com merge, sem reescrever o que já foi enviado, e mantenha o que as duas mudanças queriam. Depois siga da etapa 3 de ${join(import.meta.dirname, "SKILL.md")} até encerrar como \`pronta\` de novo. O objetivo já está combinado: só pergunte ao usuário se as duas mudanças se contradizem.`;

/** Enquanto um PR pronto espera o usuário, outro entra e os dois passam a se chocar. A tarefa volta a andar com quem a conduzia, se houver vaga. */
export async function resolverConflitos(juntas: number, agora = Date.now()): Promise<string[]> {
  const feitos: string[] = [];
  if (agora < proxima) return feitos;
  proxima = agora + 5 * MINUTO;
  const prontas = todas(agora - MES).flatMap((e) => {
    const pr = e.estado === "pronta" && !e.aceito && e.thread ? prDaProva(e) : undefined;
    return pr?.repo ? [{ id: e.id, thread: e.thread!, fim: e.fim ?? 0, repo: pr.repo, numero: pr.numero }] : [];
  });
  for (const [repo, lista] of Map.groupBy(prontas.sort((a, b) => a.fim - b.fim), (x) => x.repo)) {
    const conflitos = await emConflito(repo);
    for (const { id, thread, numero } of lista.filter((x) => conflitos.includes(x.numero))) {
      if (andando(todas(agora - MES), agora) >= juntas) return feitos;
      const c = await conversa(thread);
      if (!c || c.arquivada || c.pendentes || !["completed", "idle"].includes(c.status)) continue;
      const voltou = mudar(id, (e) => {
        if (e.estado !== "pronta" || e.aceito) return false;
        Object.assign(e, { estado: "andando", fim: undefined });
        Object.assign(e.etapas.find((x) => x.nome === "construir")!, { estado: "andando", fim: undefined, nota: `O PR #${numero} ficou em conflito com a branch principal` });
        return true;
      });
      if (!voltou) continue;
      // Se a mensagem não chegar, o lembrete do vigia chega depois, e a nota da etapa diz o que houve.
      await enviar(thread, recado(id, numero));
      feitos.push(`${id}: o PR #${numero} ficou em conflito, e a tarefa voltou a andar`);
    }
  }
  return feitos;
}
