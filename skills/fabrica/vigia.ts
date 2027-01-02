import { readFileSync } from "node:fs";
import { join } from "node:path";
import { escolher, type Config } from "./equipe.ts";
import { FALHAS, mudar, substituir, type Registro } from "./registro.ts";
import { conversa, enviar, limites, type Conversa, type Limite } from "./t3.ts";

const MINUTO = 60_000;
/** Abaixo disso a IA pode cair no meio do trabalho, então a fábrica já procura outra. */
export const SOBRA_MINIMA = 5;
/** Uma IA que caiu volta a ser tentada depois deste tempo. */
export const DESCANSO = 60 * MINUTO;
/** Uma revisão ou uma construção delegada pode levar isto sem dar notícia. */
const SILENCIO = 30 * MINUTO;
/** Depois de agir, espera a conversa reagir antes de julgar de novo. */
const REACAO = 2 * MINUTO;
const TENTATIVAS = 3;

export type Socorro = { quando: number; tipo: "trocar" | "continuar" | "lembrar"; de: string; para?: string; motivo: string };
/** Fica fora do registro da tarefa, que é da IA que a conduz: os dois escrevendo no mesmo arquivo perderiam dados. */
export type Vigia = Record<string, { socorros: Socorro[]; alerta?: string }>;
export type Tarefa = Pick<Registro, "id" | "estado" | "thread" | "risco" | "disponiveis" | "quedas" | "mexeu"> & { etapas: { estado: string }[] };
type Decisao = { tipo: Socorro["tipo"] | "avisar" | "devolver"; motivo: string };

const arquivo = (pasta: string) => join(pasta, "vigia.json");
export function lerVigia(pasta: string): Vigia {
  try {
    return JSON.parse(readFileSync(arquivo(pasta), "utf8"));
  } catch {
    return {};
  }
}

/** Só a causa sai daqui. O texto do provedor pode trazer cookie ou token, e iria para o log e para a próxima IA. */
function causa(erro = ""): { motivo: string; definitiva: boolean } {
  if (/limit|quota|usage|credit/i.test(erro)) return { motivo: "o limite da assinatura acabou", definitiva: true };
  if (/licen[cs]e|not supported/i.test(erro)) return { motivo: "a conta não tem licença para essa IA", definitiva: true };
  if (/log ?in|auth|forbidden|expired|suspended/i.test(erro)) return { motivo: "o login expirou ou foi recusado", definitiva: true };
  return { motivo: "o provedor deu erro", definitiva: false };
}
const esperando = (e: Tarefa) => e.etapas.some((x) => x.estado === "aguardando");

/** O que fazer com uma tarefa cuja conversa parou sozinha. Esperar o usuário, a CI ou outra IA não é estar parada. */
export function decidir(e: Tarefa, c: Conversa, socorros: Socorro[], agora: number): Decisao | undefined {
  if (e.estado !== "andando" || c.arquivada) return undefined;
  // O T3 guarda o que se manda a uma conversa assim e nunca entrega. A tarefa sai dela e fica esperando o usuário na fila.
  if (c.status === "failed" && /^workspace preparation failed/i.test(c.erro ?? "")) return { tipo: "devolver", motivo: "O T3 não criou a cópia do código." };
  // Com uma pergunta aberta no T3, a mensagem do vigia valeria como a resposta do usuário. Ele responde, e a troca vem depois.
  if (c.pendentes > 0) return c.status === "failed" ? { tipo: "avisar", motivo: `A IA caiu com uma pergunta aberta: ${causa(c.erro).motivo}. Responda na conversa para a tarefa seguir.` } : undefined;
  if (agora - (socorros.at(-1)?.quando ?? 0) < REACAO) return undefined;
  const recentes = socorros.filter((s) => agora - s.quando < 3 * DESCANSO && s.tipo !== "lembrar");
  if (c.status === "failed") {
    const { motivo, definitiva } = causa(c.erro);
    if (recentes.length >= TENTATIVAS) return { tipo: "avisar", motivo: `A conversa caiu ${recentes.length} vezes em 3 horas. Última causa: ${motivo}.` };
    // Conta sem limite, sem login ou sem licença não melhora tentando de novo. Um tropeço de rede, sim, uma vez.
    return { tipo: definitiva || recentes.some((s) => s.de === c.provider) ? "trocar" : "continuar", motivo };
  }
  if (esperando(e) || !["completed", "idle"].includes(c.status)) return undefined;
  if (agora - Math.max(e.mexeu, c.mexeu) < (c.esperaCi ? 3 * SILENCIO : SILENCIO)) return undefined;
  const lembretes = socorros.filter((s) => s.tipo === "lembrar" && s.quando > e.mexeu).length;
  return lembretes < 2 ? { tipo: "lembrar", motivo: "sem novidade há mais de 30 minutos" } : { tipo: "avisar", motivo: "A conversa parou e não respondeu a dois lembretes." };
}

/** Provedores que não devem receber trabalho agora: caíram há pouco, em qualquer tarefa, ou estão quase sem limite. */
export function foraDoAr(vigia: Vigia, sobras: Record<string, Limite>, agora: number, tarefas: Pick<Tarefa, "quedas">[] = []): string[] {
  const recente = (quando: number) => agora - quando < DESCANSO;
  return [...new Set([
    ...Object.values(vigia).flatMap((v) => v.socorros).filter((s) => s.tipo === "trocar" && recente(s.quando)).map((s) => s.de),
    ...tarefas.flatMap((e) => Object.entries(e.quedas ?? {})).filter(([, quando]) => recente(quando)).map(([provider]) => provider),
    ...Object.entries(sobras).filter(([, l]) => l.sobra < SOBRA_MINIMA).map(([provider]) => provider),
  ])];
}

/** Quem cai logo depois de perguntar, ou de receber a resposta, deixa a etapa como estava. */
const NAO_E_O_SIM = " Há uma etapa esperando o usuário, e esta mensagem não é a resposta dele. Se ele já respondeu na conversa depois da pergunta, siga. Se não respondeu, mostre de novo o que falta e espere.";
const recado = (tipo: Socorro["tipo"], e: Tarefa, motivo: string) => `Vigia da fábrica: ${{
  trocar: `a IA que conduzia esta tarefa caiu: ${motivo}. Você assume daqui. Leia ${join(import.meta.dirname, "SKILL.md")} inteiro, com atenção ao ponto "Você assumiu uma tarefa no meio?", e siga com a execução ${e.id} até o fim. Não use \`iniciar\`.`,
  continuar: `o turno terminou com erro: ${motivo}. Siga com a execução ${e.id} de onde parou.`,
  lembrar: `a execução ${e.id} está ${motivo}. Se ela espera outra IA ou a CI, confira se ainda estão rodando. Se não espera nada, siga de onde parou até o fim. Se precisa do usuário, marque a etapa como \`aguardando\` e diga o que falta.`,
}[tipo]}${esperando(e) ? NAO_E_O_SIM : ""}`;

/** Uma volta do vigia. Devolve o que fez, uma linha por ação. `ler` traz as tarefas como estão no momento. */
export async function vigiar(pasta: string, config: Config, ler: () => Tarefa[], agora = Date.now()): Promise<string[]> {
  const feitos: string[] = [], tarefas = ler();
  const vigia = Object.fromEntries(Object.entries(lerVigia(pasta)).filter(([id, v]) => tarefas.some((e) => e.id === id) || v.socorros.some((s) => agora - s.quando < DESCANSO)));
  let sobras: Record<string, Limite> | undefined;
  for (const e of tarefas.filter((t) => t.estado === "andando" && t.thread)) {
    const estado = vigia[e.id] ?? { socorros: [] };
    const guardar = (novo: Vigia[string]) => {
      vigia[e.id] = novo;
      substituir(arquivo(pasta), vigia);
    };
    const avisar = (motivo: string) => {
      if (estado.alerta !== motivo) feitos.push(`${e.id}: precisa de você. ${motivo}`);
      guardar({ ...estado, alerta: motivo });
    };
    const c = await conversa(e.thread!), decisao = c && decidir(e, c, estado.socorros, agora);
    if (!c) continue;
    if (!decisao) {
      if (estado.alerta) guardar({ socorros: estado.socorros }); // Voltou a andar.
      continue;
    }
    const { tipo, motivo } = decisao;
    if (tipo === "avisar") {
      avisar(motivo);
      continue;
    }
    if (tipo === "devolver") {
      mudar(e.id, (x) => {
        if (x.thread !== e.thread) return;
        x.fila = { quando: agora, falhas: FALHAS };
        delete x.thread;
      });
      feitos.push(`${e.id}: precisa de você. ${motivo}`);
      continue;
    }
    // Guarda antes de mandar: se o serviço cair no meio, ele não repete a ordem ao voltar.
    const mandar = async (para?: Parameters<typeof enviar>[2]) => {
      guardar({ socorros: [...estado.socorros, { quando: agora, tipo, de: c.provider, para: para?.provider, motivo }] });
      const foi = await enviar(e.thread!, recado(tipo, e, motivo), para);
      if (foi) feitos.push(`${e.id}: ${tipo}${para ? ` de ${c.provider} para ${para.provider}` : ""} (${motivo})`);
      else guardar(estado);
      return foi;
    };
    if (tipo === "trocar") sobras ??= await limites();
    // Alguém mexeu no registro enquanto o T3 respondia: a tarefa está viva, ou acabou de ser encerrada.
    if (ler().find((t) => t.id === e.id)?.mexeu !== e.mexeu) continue;
    if (tipo !== "trocar") {
      if (!await mandar()) avisar(`Não consegui falar com a conversa. Ela parou porque ${motivo}.`);
      continue;
    }
    const fora = foraDoAr(vigia, sobras!, agora, tarefas), livres = new Set(Object.values(config.ias).map((ia) => ia.provider).filter((p) => p !== c.provider && !fora.includes(p)));
    for (;;) {
      // Primeiro as que esta tarefa já sabe que funcionam. A que recusar a troca sai da fila.
      const conhecidas = [...livres].filter((p) => e.disponiveis?.includes(p));
      let escolha: ReturnType<typeof escolher>;
      try {
        escolha = escolher(config, { papel: "planejar", risco: e.risco, disponiveis: conhecidas.length ? conhecidas : [...livres] });
      } catch {
        avisar(`Nenhuma IA disponível para assumir. A anterior parou porque ${motivo}.`); // Tenta de novo na próxima volta.
        break;
      }
      const ia = config.ias[escolha.ia]!;
      if (await mandar({ provider: ia.provider, modelo: escolha.modelo, opcoes: { [ia.opcaoEsforco]: escolha.esforco } })) break;
      livres.delete(ia.provider);
    }
  }
  substituir(arquivo(pasta), vigia);
  return feitos;
}
