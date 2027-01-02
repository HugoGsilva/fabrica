import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { BlockList, isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { confirmar, liberado, mudar, type Execucao } from "./registro.ts";
import { enviar } from "./t3.ts";

const hex = (n = 0) => n.toString(16).toUpperCase().padStart(4, "0");
/** O número do usuário do sistema que abriu esta conexão. Só o Linux diz. */
function donoDaConexao({ remotePort, localPort }: IncomingMessage["socket"]): number | undefined {
  try {
    const conexoes = readFileSync(process.env["FABRICA_CONEXOES"] ?? "/proc/net/tcp", "utf8").split("\n").map((linha) => linha.trim().split(/\s+/));
    const [, , , estado, , , , dono, , dados] = conexoes.find((c) => c[1] === `0100007F:${hex(remotePort)}` && c[2] === `0100007F:${hex(localPort)}`) ?? [];
    // Quando um programa fecha a conexão, o sistema passa a dizer que ela é do administrador. Só vale a que está aberta.
    return estado === "01" && dados !== "0" ? Number(dono) : undefined;
  } catch {
    return undefined;
  }
}
/**
 * O login de quem abriu a página, se é uma das `pessoas`. Quem diz é o Tailscale, em um cabeçalho que qualquer programa desta máquina saberia imitar.
 * Por isso a conexão precisa ser do administrador, que é como o Tailscale roda. E o pedido não pode ter saído daqui: um agente responderia no lugar do usuário.
 */
export function quemPede(req: IncomingMessage, pessoas: string[]): string | undefined {
  const { "tailscale-user-login": login, "x-forwarded-for": origem } = req.headers;
  if (typeof login !== "string" || !pessoas.includes(login) || typeof origem !== "string" || !isIP(origem) || donoDaConexao(req.socket) !== 0) return undefined;
  const daqui = new BlockList();
  for (const { address, family } of Object.values(networkInterfaces()).flatMap((placa) => placa ?? [])) daqui.addAddress(address, family === "IPv6" ? "ipv6" : "ipv4");
  return daqui.check(origem, isIP(origem) === 6 ? "ipv6" : "ipv4") ? undefined : login;
}

/** Muda quando muda o que a pessoa leu para decidir. No aceite, ela leu também o número do PR. */
export const versao = ({ objetivo, risco, fim }: Execucao, pr?: number) => createHash("sha256").update(JSON.stringify([objetivo, risco, fim, pr])).digest("hex").slice(0, 16);
export function exigirVersao(e: Execucao, lida: unknown, pr?: number): void {
  if (versao(e, pr) !== lida) throw new Error("A tarefa mudou depois que você abriu esta página. Leia de novo antes de responder.");
}

const SKILL = join(import.meta.dirname, "SKILL.md");
/** O sim do usuário ao objetivo que ele leu no quadro. Devolve o que mostrar a ele. */
export async function dizerSim(id: string, lida: unknown): Promise<string> {
  const thread = mudar(id, (e) => {
    if (e.estado !== "andando" || !e.objetivo?.texto || liberado(e)) throw new Error("Esta tarefa não espera mais o seu sim.");
    exigirVersao(e, lida);
    confirmar(e, Date.now());
    return e.thread;
  });
  const avisou = thread && await enviar(thread, `O usuário leu o objetivo da execução ${id} no quadro da fábrica e disse sim. O registro dela já está confirmado, e é ele que prova esta resposta. Siga, sem pedir o sim de novo. Você mostrou outras tarefas junto? Esta resposta vale só para esta.`);
  return avisou ? "Sim registrado. A conversa já vai seguir." : "Sim registrado, mas o T3 não entregou o aviso. Abra a conversa e diga para seguir.";
}
/** Depois do merge que a pessoa pediu, quem fez a tarefa confere se deu certo. */
export const avisarQueEntrou = (e: Execucao) => enviar(e.thread ?? "", `O usuário aceitou o PR #${e.aceito!.pr} da execução ${e.id} no quadro da fábrica, e ele já entrou, no commit ${e.aceito!.commit}. Falta só conferir o que vem depois do merge, como diz a etapa 5 de ${SKILL}: a CI desse commit na branch que recebeu o PR e, se o merge publica, a versão nova respondendo. Não mude código e não reabra a tarefa.`);
