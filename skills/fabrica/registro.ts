import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Risco } from "./equipe.ts";

/** Onde ficam as execuções e as preferências desta máquina. */
export const PASTA = process.env["FABRICA_PASTA"] ?? join(homedir(), ".fabrica");

export type Etapa = { nome: string; estado: string; ia?: string; modelo?: string; nota?: string; inicio?: number; fim?: number };
export type Prova = { comando: string; codigo: number; saida: string; ms: number; quando: number; pegaBug?: string; commit?: string };
export type Achado = { id: number; tipo: string; texto: string; local?: string; estado: string };
export type Objetivo = { texto: string; criterios: { texto: string; prova?: string; commit?: string }[]; confirmado: boolean; contestado?: string };
export type Chamada = { papel: string; etapa: string; ia: string; modelo: string; esforco: string; commit?: string; respondida?: boolean };
export type Conferido = { pasta: string; base: string; motivo: string };
export type Atrito = { chave: string; texto: string; sugestao?: string; enviado?: boolean };
export type Execucao = {
  id: string; titulo: string; projeto: string; inicio: number; fim?: number;
  estado: string; nota?: string; etapas: Etapa[]; provas: Prova[]; achados: Achado[]; atritos?: Atrito[];
  /** Pasta em que a tarefa começou, e a conversa do T3 que a conduz. É por ela que o vigia socorre a tarefa. */
  pasta?: string; thread?: string;
  objetivo?: Objetivo;
  /** O texto do usuário e a versão refinada, que é a que os agentes recebem. Nulo enquanto falta refinar. */
  pedido?: { original: string; texto: string; semAgente?: string } | null;
  /** Sem risco, a execução é de uma versão antiga e fica isenta das travas que dependem dele. */
  risco?: Risco; motivoRisco?: string; conferido?: Conferido; semTeste?: string;
  chamadas?: Chamada[]; disponiveis?: string[];
  /** Toda IA que mexeu no código, mesmo que tenha caído no meio. Nenhuma delas revisa. */
  construiram?: string[];
  /** Provedores que falharam nesta tarefa. Ficam de fora até o fim, a não ser que sejam pedidos com `--ia`. */
  cairam?: string[];
  /** Quando cada provedor falhou, para as outras tarefas também o evitarem por um tempo. */
  quedas?: Record<string, number>;
  /** Quantas vezes o trabalho parou esperando o usuário. */
  esperas?: number;
  /** Defeitos que só apareceram depois da entrega. */
  escaparam?: string[];
  /** Por que uma checagem local que falhou não conta, com a CI verde no mesmo commit. */
  ciCobre?: string;
  /** Por que o commit feito depois da última revisão não precisa ser relido. */
  semReleitura?: string;
  /** O merge feito pela própria fábrica, com o aceite automático do projeto. */
  aceito?: { pr: number; commit: string; quando: number };
};
/** `mexeu` é a data do arquivo: todo comando grava nele. */
export type Registro = Execucao & { mexeu: number };

/** Risco baixo segue sem esperar o sim: só é publicado pelo usuário ou pelo aceite automático que ele ligou. */
export const liberado = (e: Execucao) => !e.objetivo || e.objetivo.confirmado || (e.risco === "baixo" && e.objetivo.texto !== "");

export function arquivo(id: string): string {
  if (!/^[a-z0-9-]{1,40}$/.test(id)) throw new Error(`ID inválido: ${id}`);
  return join(PASTA, `${id}.json`);
}
export const ler = (id: string): Execucao => JSON.parse(readFileSync(arquivo(id), "utf8"));
/** Da mais nova para a mais antiga, só as que mudaram depois de `desde`. A pasta também guarda arquivos pessoais, que não são execuções. */
export const todas = (desde = 0): Registro[] => (existsSync(PASTA) ? readdirSync(PASTA) : []).filter((f) => /^[a-z0-9]{8}-[a-z0-9]{1,4}\.json$/.test(f))
  .flatMap((f) => {
    try {
      const mexeu = statSync(join(PASTA, f)).mtimeMs;
      return mexeu < desde ? [] : [{ ...ler(basename(f, ".json")), mexeu }];
    } catch {
      return []; // Um arquivo ilegível não pode esconder as outras tarefas.
    }
  }).sort((a, b) => b.inicio - a.inicio);
/**
 * Só um comando por vez muda um arquivo: dois ao mesmo tempo perderiam a mudança de um deles.
 * Devolve a função que solta a trava. Se o comando falhar, ela se solta na saída do processo.
 */
export function travar(caminho: string): () => void {
  const trava = `${caminho}.trava`;
  mkdirSync(dirname(caminho), { recursive: true });
  for (let vez = 1; ; vez++) {
    try {
      writeFileSync(trava, String(process.pid), { flag: "wx" });
      break;
    } catch (erro) {
      // Sem permissão para escrever, esperar não adianta. No Windows, uma trava que está sendo apagada também recusa por um instante.
      if ((erro as NodeJS.ErrnoException).code !== "EEXIST" && vez >= 10) throw erro;
      if (vez === 300) throw new Error(`Não gravei: outro comando está mudando ${basename(caminho)}. Tente de novo.`);
      if (abandonada(trava)) {
        // Tirar também exige trava: quem chegasse atrasado apagaria a de quem acabou de entrar.
        const soltar = travar(trava);
        if (abandonada(trava)) remover(trava);
        soltar();
      }
      pausar(100);
    }
  }
  const soltar = () => {
    if (donoDa(trava) === process.pid) remover(trava);
  };
  process.once("exit", soltar);
  return soltar;
}
const pausar = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** O número do processo que pegou a trava. Zero se ela sumiu, ou se ele ainda não o escreveu. */
function donoDa(trava: string): number {
  try {
    return Number(readFileSync(trava, "utf8"));
  } catch {
    return 0;
  }
}
/** O dono morreu no meio. A idade cobre quem morreu antes de escrever o número, e o número que outro programa herdou. */
function abandonada(trava: string): boolean {
  const criada = statSync(trava, { throwIfNoEntry: false })?.mtimeMs, dono = donoDa(trava);
  if (!criada) return false;
  if (Date.now() - criada > (dono ? 10 * 60_000 : 10_000)) return true;
  try {
    if (dono) process.kill(dono, 0); // O sinal 0 não encerra nada: só pergunta se o processo existe.
    return false;
  } catch (erro) {
    return (erro as NodeJS.ErrnoException).code === "ESRCH";
  }
}
function remover(trava: string): void {
  try {
    rmSync(trava, { recursive: true }); // Uma versão antiga usava uma pasta.
  } catch {
    // Outro comando já a removeu.
  }
}
/** Troca o arquivo de uma vez: quem lê nunca encontra um pela metade. */
export function substituir(caminho: string, dados: unknown): void {
  mkdirSync(dirname(caminho), { recursive: true });
  writeFileSync(`${caminho}.tmp`, JSON.stringify(dados));
  for (let vez = 1; ; vez++) {
    try {
      return renameSync(`${caminho}.tmp`, caminho);
    } catch (erro) {
      if (vez === 500) throw erro;
      pausar(20); // No Windows, quem está lendo o arquivo impede a troca por um instante.
    }
  }
}
export const gravar = (e: Execucao) => substituir(arquivo(e.id), e);
