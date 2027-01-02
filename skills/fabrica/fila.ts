import { join } from "node:path";
import { escolher, type Config, type Escolha } from "./equipe.ts";
import { basePadrao, git, pastaPrincipal } from "./projeto.ts";
import { FALHAS, liberado, mudar, PASTA, todas, travar, type Execucao, type Registro } from "./registro.ts";
import { abrir, limites, procurar, type Limite } from "./t3.ts";
import { DESCANSO, foraDoAr, lerVigia } from "./vigia.ts";

const MINUTO = 60_000, HORA = 60 * MINUTO, MES = 30 * 24 * HORA;
/** Levar uma tarefa até o fim gasta muito mais do que responder a uma chamada. Com menos que isto, a IA pode acabar no meio. */
const FOLGA = 20;
/** A tarefa que não abriu espera isto antes de tentar de novo. É tempo de sobra para o T3 reiniciar. */
const ESPERA = 10 * MINUTO;

/** Usa a máquina agora. Quem espera o usuário, ou não dá notícia há horas, não segura a vaga dos outros. */
const ocupa = (e: Registro, agora: number) => e.estado === "andando" && !e.fila && agora - e.mexeu < 3 * HORA && !e.etapas.some((x) => x.estado === "aguardando");
/** Conversas trabalhando. Uma que planeja várias tarefas conta uma vez. */
const andando = (tarefas: Registro[], agora: number) => new Set(tarefas.filter((e) => ocupa(e, agora)).map((e) => e.thread ?? e.id)).size;
/** O sim vale na saída também: o risco pode ter subido enquanto ela esperava. */
const naFila = (tarefas: Registro[]) => tarefas.filter((e) => e.estado === "andando" && e.fila && e.fila.falhas < FALHAS && liberado(e)).sort((a, b) => a.fila!.quando - b.fila!.quando);

/** Deixa a tarefa para outra conversa, que abre quando houver vaga. Só entra o que pode ir até o fim sem perguntar nada. */
export function porNaFila(id: string): void {
  mudar(id, (e) => {
    if (e.estado !== "andando") throw new Error(`${id} já foi encerrada.`);
    if (e.thread && e.thread !== process.env["T3CODE_THREAD_ID"]) throw new Error(`${id} já anda em outra conversa.`);
    if (e.pedido === null || !e.objetivo?.texto || !liberado(e)) throw new Error(`${id} ainda não pode sair daqui: falta o objetivo registrado, com o sim do usuário ou risco baixo.`);
    e.fila = { quando: Date.now(), falhas: 0 };
    e.pasta = pastaPrincipal(e.pasta ?? "."); // A worktree em que ela nasceu pode ser apagada antes da vez dela.
    delete e.thread; // Quem conduz agora é a conversa que vai abrir.
  });
}

/** Quem conduz: a IA com menos tarefas, e com limite para levar uma até o fim. Sem nenhuma folgada, vale quem estiver de pé. */
function condutora(config: Config, e: Registro, tarefas: Registro[], sobras: Record<string, Limite>, agora: number): Escolha | undefined {
  const fora = foraDoAr(lerVigia(PASTA), sobras, agora, tarefas.filter((t) => agora - t.mexeu < DESCANSO));
  const dePe = Object.values(config.ias).map((ia) => ia.provider).filter((p) => !fora.includes(p));
  const conhecidas = dePe.filter((p) => e.disponiveis?.includes(p)), podem = conhecidas.length ? conhecidas : dePe;
  const folgadas = podem.filter((p) => (sobras[p]?.sobra ?? 100) >= FOLGA);
  const ocupadas = tarefas.filter((t) => ocupa(t, agora)).flatMap((t) => t.conduz ?? t.etapas.find((x) => x.nome === "planejar")?.ia ?? []);
  try {
    return escolher(config, { papel: "planejar", risco: e.risco, variar: true, disponiveis: folgadas.length ? folgadas : podem, chamadas: ocupadas });
  } catch {
    return undefined;
  }
}

const recado = (e: Execucao) => `Fábrica: a execução ${e.id} saiu da fila e é sua, até o fim. O objetivo já está combinado: está no registro dela, com o pedido do usuário. Leia ${join(import.meta.dirname, "SKILL.md")} inteiro e comece pelo ponto "Você assumiu uma tarefa no meio?". Não use \`iniciar\`. Ela já foi encerrada, ou o \`thread\` do registro é o de outra conversa? Então não é mais sua: encerre o turno sem mexer em nada.`;

/** Liga a tarefa à conversa que abriu, se ela não foi encerrada nem assumida por outra nesse meio-tempo. */
const entregar = (id: string, thread: string, conduz?: string) => mudar(id, (x) => {
  if (!x.fila && x.thread !== thread) return false;
  delete x.fila;
  Object.assign(x, { thread, conduz });
  return true;
});

/** Abre uma conversa do T3 para cada tarefa que couber agora, da mais antiga para a mais nova. Devolve o que fez, uma linha por tarefa. */
export async function andarFila(config: Config, juntas: number): Promise<string[]> {
  const feitos: string[] = [], proxima = (tarefas: Registro[], agora: number) => naFila(tarefas).find((e) => e.fila!.quando <= agora);
  // Sem mais tentativas, a conversa ainda pode aparecer enquanto durar a última espera.
  const perdidas = (tarefas: Registro[], agora: number) => tarefas.filter((e) => e.estado === "andando" && e.fila?.falhas && (e.fila.falhas < FALHAS || agora < e.fila.quando));
  const agora = Date.now(), antes = todas(agora - MES);
  if (!proxima(antes, agora) && !perdidas(antes, agora).length) return feitos;
  let soltar: () => void;
  try {
    soltar = travar(join(PASTA, "fila"), 1, HORA);
  } catch {
    return feitos; // Outro comando já está abrindo conversas, e ele relê a fila a cada uma.
  }
  try {
    // Uma conversa pode abrir sem que a resposta chegue. Antes de abrir outra, procura por ela.
    const semNoticia = new Set<string>();
    for (const e of perdidas(todas(agora - MES), agora)) {
      const thread = await procurar(e.pasta!, e);
      if (thread === undefined) semNoticia.add(e.id);
      else if (thread && entregar(e.id, thread)) feitos.push(`${e.id}: a conversa já tinha aberto (${e.titulo})`);
    }
    const sobras = await limites();
    for (;;) {
      const agora = Date.now(), tarefas = todas(agora - MES), e = proxima(tarefas, agora);
      if (!e || andando(tarefas, agora) >= juntas) return feitos;
      const escolha = condutora(config, e, tarefas, sobras, agora);
      // Reserva a tarefa e conta a tentativa antes de abrir. Se este comando morrer no meio, ela volta à fila sozinha.
      const minha = mudar(e.id, (x) => x.estado === "andando" && x.fila && x.fila.quando <= agora && (x.fila = { quando: agora + ESPERA, falhas: x.fila.falhas + (escolha ? 1 : 0) }));
      if (!minha) continue;
      if (!escolha) {
        feitos.push(`${e.id}: continua na fila, sem nenhuma IA disponível agora`);
        continue;
      }
      const { provider, opcaoEsforco } = config.ias[escolha.ia]!;
      git(e.pasta!, "fetch", "--quiet", "origin");
      // Sem saber se a conversa dela já existe, abrir outra poria duas IAs na mesma tarefa. Conta como falha, para não ficar assim para sempre.
      const thread = semNoticia.has(e.id) ? undefined : await abrir(e.pasta!, e, recado(e), { provider, modelo: escolha.modelo, opcoes: { [opcaoEsforco]: escolha.esforco } }, basePadrao(e.pasta!));
      if (!thread) {
        // Com o T3 fora do ar, as outras gastariam as tentativas delas à toa.
        feitos.push(`${e.id}: o T3 não abriu a conversa. O projeto ${e.pasta} está registrado nele?`);
        return feitos;
      }
      feitos.push(entregar(e.id, thread, escolha.ia) ? `${e.id}: aberta com ${escolha.ia} (${e.titulo})` : `${e.id}: foi encerrada ou assumida enquanto a conversa abria`);
    }
  } finally {
    soltar();
  }
}

/** Uma linha com o tamanho da fila, para quem acabou de mexer nela. */
export function resumoDaFila(juntas: number): string {
  const agora = Date.now(), tarefas = todas(agora - MES);
  return `Andando: ${andando(tarefas, agora)} de ${juntas}. Na fila: ${naFila(tarefas).length}.`;
}
