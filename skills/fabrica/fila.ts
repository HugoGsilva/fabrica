import { existsSync } from "node:fs";
import { join } from "node:path";
import { escolher, type Config, type Escolha } from "./equipe.ts";
import { basePadrao, chaveDoProjeto, git, pastaPrincipal, repositorio } from "./projeto.ts";
import { esperaPor, FALHAS, lerSeDer, liberado, mudar, PASTA, todas, travar, type Execucao, type Registro } from "./registro.ts";
import { abrir, conversas, limites, procurar, type Limite } from "./t3.ts";
import { DESCANSO, foraDoAr, lerVigia } from "./vigia.ts";

const MINUTO = 60_000, HORA = 60 * MINUTO, MES = 30 * 24 * HORA;
/** Levar uma tarefa até o fim gasta muito mais do que responder a uma chamada. Com menos que isto, a IA pode acabar no meio. */
const FOLGA = 20;
/** A tarefa que não abriu espera isto antes de tentar de novo. É tempo de sobra para o T3 reiniciar. */
const ESPERA = 10 * MINUTO;

/** Está sendo feita agora. Quem espera o usuário, ou não dá notícia há horas, não segura a vaga dos outros. */
const ocupa = (e: Registro, agora: number) => e.estado === "andando" && !e.fila && agora - e.mexeu < 3 * HORA && !e.etapas.some((x) => x.estado === "aguardando");
/** Conversas em andamento. Uma que planeja várias tarefas conta uma vez. A que só espera a CI, que roda no GitHub, deixa a máquina livre. */
async function contar(tarefas: Registro[], agora: number): Promise<{ trabalham: number; esperamCi: number }> {
  const vivas = tarefas.filter((e) => ocupa(e, agora)), ids = [...new Set(vivas.map((e) => e.thread ?? e.id))];
  const porProjeto = Map.groupBy(vivas.filter((e) => e.thread && e.pasta && existsSync(e.pasta)), (e) => e.projeto);
  const sabidas = await Promise.all([...porProjeto.values()].map(([e]) => conversas(e!.pasta!)));
  const esperamCi = ids.filter((id) => sabidas.some((c) => c[id]?.soEsperaCi)).length;
  return { trabalham: ids.length - esperamCi, esperamCi };
}
/** Cabe mais uma: há vaga, e as que esperam a CI não são tantas que, acordando juntas, encham a máquina. `alem` é quanto pode passar dos dois limites. */
export async function cabe(tarefas: Registro[], agora: number, juntas: number, alem = 0): Promise<boolean> {
  const { trabalham, esperamCi } = await contar(tarefas, agora);
  return trabalham < juntas + alem && trabalham + esperamCi < 2 * juntas + alem;
}
/** O sim vale na saída também: o risco pode ter subido enquanto ela esperava. */
const naFila = (tarefas: Registro[]) => tarefas.filter((e) => e.estado === "andando" && e.fila && e.fila.falhas < FALHAS && liberado(e)).sort((a, b) => a.fila!.quando - b.fila!.quando);

const dependeDe = (id: string, outra: string): boolean => lerSeDer(id)?.depois?.some((x) => x === outra || dependeDe(x, outra)) ?? false;
/** O `dono/nome` no GitHub. Em outro lugar, a chave do perfil, que pode se repetir entre donos diferentes. */
const qualRepo = (pasta: string) => repositorio(pasta) ?? chaveDoProjeto(pasta);
/** O que a tarefa esperava está na branch de onde ela vai partir. Não está se o PR entrou em outra branch, ou se não deu para baixar a principal. */
const baseTem = (e: Execucao, base: string) => (e.depois ?? []).map(lerSeDer).every((x) => qualRepo(x?.pasta ?? e.pasta!) !== qualRepo(e.pasta!) || git(e.pasta!, "merge-base", "--is-ancestor", x?.aceito?.commit ?? "", base) !== undefined);
/** Abrir conversas e dizer quem espera quem são coisas que só um comando faz por vez. */
const travarFila = (tentativas: number) => travar(join(PASTA, "fila"), tentativas, HORA);

/** Deixa a tarefa para outra conversa, que abre quando houver vaga e as de `depois` já tiverem entrado. Só vai para a fila o que pode ir até o fim sem perguntar nada. */
export function porNaFila(id: string, depois: string[] = []): void {
  const soltar = depois.length ? travarFila(600) : () => {};
  try {
    for (const outra of depois) {
      if (!lerSeDer(outra)) throw new Error(`${id} não foi para a fila: a tarefa ${outra} não existe.`);
      if (outra === id || dependeDe(outra, id)) throw new Error(`${id} não foi para a fila: ela e ${outra} esperariam uma pela outra.`);
    }
    mudar(id, (e) => {
      if (e.estado !== "andando") throw new Error(`${id} já foi encerrada.`);
      if (e.thread && e.thread !== process.env["T3CODE_THREAD_ID"]) throw new Error(`${id} já anda em outra conversa.`);
      if (e.pedido === null || !e.objetivo?.texto || !liberado(e)) throw new Error(`${id} ainda não pode sair daqui: falta o objetivo registrado, com o sim do usuário ou risco baixo.`);
      e.fila = { quando: Date.now(), falhas: 0 };
      e.depois = depois.length ? depois : undefined;
      e.pasta = pastaPrincipal(e.pasta ?? "."); // A worktree em que ela nasceu pode ser apagada antes da vez dela.
      delete e.thread; // Quem conduz agora é a conversa que vai abrir.
    });
  } finally {
    soltar();
  }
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

/** A trava da fila só separa um processo do outro. Na máquina central, o vigia e os botões do quadro são o mesmo. */
let abrindo = false;
/** Abre uma conversa do T3 para cada tarefa que couber agora, da mais antiga para a mais nova. Devolve o que fez, uma linha por tarefa. */
export async function andarFila(config: Config, juntas: number): Promise<string[]> {
  const feitos: string[] = [], proxima = (tarefas: Registro[], agora: number) => naFila(tarefas).find((e) => e.fila!.quando <= agora && !esperaPor(e));
  if (abrindo || !proxima(todas(Date.now() - MES), Date.now())) return feitos;
  let soltar: () => void;
  try {
    soltar = travarFila(1);
  } catch {
    return feitos; // Outro comando já está abrindo conversas, e ele relê a fila a cada uma.
  }
  abrindo = true;
  try {
    const sobras = await limites();
    for (;;) {
      const agora = Date.now(), tarefas = todas(agora - MES), e = proxima(tarefas, agora);
      if (!e || !await cabe(tarefas, agora, juntas)) return feitos;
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
      const base = basePadrao(e.pasta!); // Em uma cópia nova, só depois de baixar dá para saber qual é a principal.
      if (!baseTem(e, base)) {
        feitos.push(`${e.id}: continua na fila: a branch principal daqui ainda não tem o que a outra entregou`);
        continue;
      }
      // A conversa dela pode ter aberto sem que a resposta chegasse. Se nem isso o T3 responde, abrir outra poria duas IAs na mesma tarefa.
      const antiga = await procurar(e.pasta!, e), thread = antiga !== null ? antiga : await abrir(e.pasta!, e, recado(e), { provider, modelo: escolha.modelo, opcoes: { [opcaoEsforco]: escolha.esforco } }, base);
      if (!thread) {
        // Com o T3 fora do ar, as outras gastariam as tentativas delas à toa.
        feitos.push(`${e.id}: o T3 não abriu a conversa. O projeto ${e.pasta} está registrado nele?`);
        return feitos;
      }
      if (!entregar(e.id, thread, antiga ? undefined : escolha.ia)) feitos.push(`${e.id}: foi encerrada ou assumida enquanto a conversa abria`);
      else feitos.push(`${e.id}: ${antiga ? "a conversa já tinha aberto" : `aberta com ${escolha.ia}`} (${e.titulo})`);
    }
  } finally {
    abrindo = false;
    soltar();
  }
}

/** Uma linha com o tamanho da fila, para quem acabou de mexer nela. */
export async function resumoDaFila(juntas: number): Promise<string> {
  const agora = Date.now(), tarefas = todas(agora - MES), fila = naFila(tarefas), presas = fila.filter(esperaPor).length, { trabalham, esperamCi } = await contar(tarefas, agora);
  return `Andando: ${trabalham} de ${juntas}${esperamCi ? `, e ${esperamCi} só esperando a CI` : ""}. Na fila: ${fila.length}${presas ? `, das quais ${presas} esperando outra entrar` : ""}.`;
}
