import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { escolher, type Config, type Risco } from "./equipe.ts";
import { conversa, enviar, limites, type Conversa, type Limite } from "./t3.ts";
import { ocultar } from "./texto.ts";

const MINUTO = 60_000;
/** Abaixo disso a IA pode cair no meio do trabalho, então a fábrica já procura outra. */
export const SOBRA_MINIMA = 5;
/** Uma IA que caiu volta a ser tentada depois deste tempo. */
const DESCANSO = 60 * MINUTO;
/** Uma revisão ou uma construção delegada pode levar isto sem dar notícia. */
const SILENCIO = 30 * MINUTO;
const TENTATIVAS = 3;

export type Socorro = { quando: number; tipo: "trocar" | "continuar" | "lembrar"; de: string; para?: string; motivo: string };
/** Fica fora do registro da tarefa, que é da IA que a conduz: os dois escrevendo no mesmo arquivo perderiam dados. */
export type Vigia = Record<string, { socorros: Socorro[]; alerta?: string }>;
type Tarefa = { id: string; estado: string; thread?: string; risco?: Risco; etapas: { estado: string }[] };
type Decisao = { tipo: Socorro["tipo"] | "avisar"; motivo: string };

const arquivo = (pasta: string) => join(pasta, "vigia.json");
export function lerVigia(pasta: string): Vigia {
  try {
    return JSON.parse(readFileSync(arquivo(pasta), "utf8"));
  } catch {
    return {};
  }
}
function gravar(pasta: string, vigia: Vigia): void {
  mkdirSync(pasta, { recursive: true });
  writeFileSync(`${arquivo(pasta)}.tmp`, JSON.stringify(vigia));
  renameSync(`${arquivo(pasta)}.tmp`, arquivo(pasta));
}

/** O que fazer com uma tarefa cuja conversa parou sozinha. Esperar o usuário, a CI ou outra IA não é estar parada. */
export function decidir(e: Tarefa, c: Conversa, socorros: Socorro[], mexeu: number, agora: number): Decisao | undefined {
  if (e.estado !== "andando" || c.arquivada) return undefined;
  const recentes = socorros.filter((s) => agora - s.quando < 3 * DESCANSO && s.tipo !== "lembrar");
  if (c.status === "failed") {
    const motivo = ocultar(c.erro ?? "sem mensagem de erro").replace(/\s+/g, " ").trim().slice(0, 300);
    if (recentes.length >= TENTATIVAS) return { tipo: "avisar", motivo: `A conversa falhou ${recentes.length} vezes. Último erro: ${motivo}` };
    // Conta sem limite, sem login ou sem licença não melhora tentando de novo. Um tropeço de rede, sim, uma vez.
    const definitivo = /limit|quota|usage|credit|licen[cs]e|log ?in|auth|unauthorized|forbidden|expired|suspended|not supported/i.test(motivo);
    return { tipo: definitivo || recentes.some((s) => s.de === c.provider) ? "trocar" : "continuar", motivo };
  }
  const esperando = e.etapas.some((x) => x.estado === "aguardando") || c.pendentes > 0;
  if (esperando || !["completed", "idle"].includes(c.status)) return undefined;
  if (agora - Math.max(mexeu, c.mexeu) < (c.esperaCi ? 3 * SILENCIO : SILENCIO)) return undefined;
  const lembretes = socorros.filter((s) => s.tipo === "lembrar" && s.quando > mexeu).length;
  return lembretes < 2 ? { tipo: "lembrar", motivo: "sem novidade há mais de 30 minutos" } : { tipo: "avisar", motivo: "A conversa parou e não respondeu a dois lembretes." };
}

/** Provedores que não devem receber trabalho agora: caíram há pouco ou estão quase sem limite. */
export function foraDoAr(vigia: Vigia, sobras: Record<string, Limite>, agora: number): string[] {
  const caidos = Object.values(vigia).flatMap((v) => v.socorros).filter((s) => s.tipo === "trocar" && agora - s.quando < DESCANSO).map((s) => s.de);
  return [...new Set([...caidos, ...Object.entries(sobras).filter(([, l]) => l.sobra < SOBRA_MINIMA).map(([provider]) => provider)])];
}

const recado = (tipo: Socorro["tipo"], id: string, motivo: string) => ({
  trocar: `Vigia da fábrica: a IA que conduzia esta tarefa caiu (${motivo}). Você assume daqui. Leia ${join(import.meta.dirname, "SKILL.md")}, no ponto "Você assumiu uma tarefa no meio?", e siga com a execução ${id} até o fim. Não use \`iniciar\`.`,
  continuar: `Vigia da fábrica: o turno terminou com erro (${motivo}). Siga com a execução ${id} de onde parou.`,
  lembrar: `Vigia da fábrica: a execução ${id} está ${motivo}. Se ela espera outra IA ou a CI, confira se ainda estão rodando. Se não espera nada, siga de onde parou até o fim. Se precisa do usuário, marque a etapa como \`aguardando\` e diga o que falta.`,
})[tipo];

/** Uma volta do vigia. Devolve o que fez, uma linha por ação. */
export async function vigiar(pasta: string, config: Config, tarefas: (Tarefa & { mexeu: number })[], agora = Date.now()): Promise<string[]> {
  const feitos: string[] = [], ativas = tarefas.filter((e) => e.estado === "andando" && e.thread);
  const vigia = Object.fromEntries(Object.entries(lerVigia(pasta)).filter(([id, v]) => tarefas.some((e) => e.id === id) || v.socorros.some((s) => agora - s.quando < DESCANSO)));
  let sobras: Record<string, Limite> | undefined;
  for (const e of ativas) {
    const c = await conversa(e.thread!);
    if (!c) continue;
    const estado = vigia[e.id] ?? { socorros: [] }, decisao = decidir(e, c, estado.socorros, e.mexeu, agora);
    const { alerta: _, ...semAlerta } = estado;
    if (!decisao) {
      if (estado.alerta) vigia[e.id] = semAlerta; // Voltou a andar.
      continue;
    }
    if (decisao.tipo === "avisar") {
      vigia[e.id] = { ...estado, alerta: decisao.motivo };
      if (estado.alerta !== decisao.motivo) feitos.push(`${e.id}: precisa de você. ${decisao.motivo}`);
      continue;
    }
    let para: Parameters<typeof enviar>[2];
    if (decisao.tipo === "trocar") {
      sobras ??= await limites();
      const fora = new Set([c.provider, ...foraDoAr(vigia, sobras, agora)]);
      const disponiveis = Object.values(config.ias).map((ia) => ia.provider).filter((provider) => !fora.has(provider));
      try {
        const escolha = escolher(config, { papel: "planejar", risco: e.risco, disponiveis }), ia = config.ias[escolha.ia]!;
        para = { provider: ia.provider, modelo: escolha.modelo, opcoes: { [ia.opcaoEsforco]: escolha.esforco } };
      } catch {
        // Ninguém livre agora. Tenta de novo na próxima volta, quando algum limite pode ter voltado.
        vigia[e.id] = { ...estado, alerta: `Nenhuma IA disponível para assumir. Motivo da queda: ${decisao.motivo}` };
        continue;
      }
    }
    if (!await enviar(e.thread!, recado(decisao.tipo, e.id, decisao.motivo), para)) {
      vigia[e.id] = { ...estado, alerta: `Não consegui falar com a conversa. ${decisao.motivo}` };
      continue;
    }
    vigia[e.id] = { socorros: [...estado.socorros, { quando: agora, tipo: decisao.tipo, de: c.provider, para: para?.provider, motivo: decisao.motivo }] };
    feitos.push(`${e.id}: ${decisao.tipo}${para ? ` de ${c.provider} para ${para.provider}` : ""} (${decisao.motivo})`);
  }
  gravar(pasta, vigia);
  return feitos;
}
