import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PASTA } from "./registro.ts";

const RAIZ = join(PASTA, "telas"), MES = 30 * 24 * 3_600_000, LIMITE = 5 * 1024 * 1024;
const TIPOS: Record<string, string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" };

/** Vale o conteúdo, e não o nome: o painel entrega o arquivo ao navegador. */
function extensao(dados: Buffer): string | undefined {
  const comeco = dados.toString("latin1", 0, 12);
  if (comeco.startsWith("\x89PNG\r\n\x1a\n")) return "png";
  if (comeco.startsWith("\xff\xd8\xff")) return "jpg";
  return /^RIFF[^]{4}WEBP$/.test(comeco) ? "webp" : undefined;
}

/** Copia a captura para junto do registro da tarefa e devolve o nome que ela recebeu. Saem as de tarefas sem novidade há um mês. */
export function guardarTela(id: string, caminho: string): string {
  const dados = readFileSync(caminho), tipo = extensao(dados);
  if (!tipo || dados.length > LIMITE) throw new Error(`${caminho} não serve como captura: use PNG, JPEG ou WebP de até 5 MB.`);
  mkdirSync(join(RAIZ, id), { recursive: true });
  // Vale a data do registro, sem ler o que há nele: um arquivo ocupado por outro programa não pode custar as capturas da tarefa.
  const novidade = (tarefa: string) => statSync(join(PASTA, `${tarefa}.json`), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  for (const pasta of readdirSync(RAIZ).filter((x) => x !== id && Date.now() - novidade(x) > MES)) rmSync(join(RAIZ, pasta), { recursive: true, force: true });
  const nome = `${createHash("sha256").update(dados).digest("hex").slice(0, 16)}.${tipo}`;
  writeFileSync(join(RAIZ, id, nome), dados);
  return nome;
}

/** A captura pedida pelo navegador. Só existe o que tem o formato de nome que a fábrica dá. */
export function lerTela(caminho: string): { tipo: string; dados: Buffer } | undefined {
  const [, id, nome, tipo] = /^\/telas\/([a-z0-9-]{1,40})\/([0-9a-f]{16}\.(png|jpg|webp))$/.exec(caminho) ?? [];
  return id && nome && tipo ? { tipo: TIPOS[tipo]!, dados: readFileSync(join(RAIZ, id, nome)) } : undefined;
}
