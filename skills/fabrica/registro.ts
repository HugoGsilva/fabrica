import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Risco } from "./equipe.ts";

/** Onde ficam as execuções e as preferências desta máquina. */
export const PASTA = process.env["FABRICA_PASTA"] ?? join(homedir(), ".fabrica");

export type Etapa = { nome: string; estado: string; ia?: string; modelo?: string; nota?: string; inicio?: number; fim?: number };
export type Prova = { comando: string; codigo: number; saida: string; ms: number; quando: number; pegaBug?: string; commit?: string };
export type Achado = { id: number; tipo: string; texto: string; local?: string; estado: string };
/** `telas` são os nomes das capturas que mostram o critério atingido. */
export type Criterio = { texto: string; prova?: string; commit?: string; telas?: string[] };
export type Objetivo = { texto: string; criterios: Criterio[]; confirmado: boolean; contestado?: string;
  /** O sim veio junto com o pedido, antes de o usuário ver este objetivo. */
  antecipado?: boolean;
};
export type Chamada = { papel: string; etapa: string; ia: string; modelo: string; esforco: string; commit?: string; respondida?: boolean; quando?: number };
export type Conferido = { pasta: string; base: string; motivo: string };
export type Atrito = { chave: string; texto: string; sugestao?: string; enviado?: boolean };
export type Execucao = {
  id: string; titulo: string; projeto: string; inicio: number; fim?: number;
  estado: string; nota?: string; etapas: Etapa[]; provas: Prova[]; achados: Achado[]; atritos?: Atrito[];
  /** Pasta em que a tarefa começou, e a conversa do T3 que a conduz. É por ela que o vigia socorre a tarefa. */
  pasta?: string; thread?: string;
  /** Espera uma vaga para seguir na própria conversa, e não abre antes de `quando`. `falhas` conta as vezes em que o T3 não a abriu. */
  fila?: { quando: number; falhas: number };
  /** Tarefas que precisam estar na branch principal antes de esta sair da fila. */
  depois?: string[];
  /** A IA que a fila pôs para conduzir. */
  conduz?: string;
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
  /** O PR entrou na branch principal, pela própria fábrica ou, com `porFora`, pelas mãos do usuário. */
  aceito?: { pr: number; commit: string; quando: number; porFora?: true };
  /** O PR foi fechado sem entrar. */
  recusado?: boolean;
  /** O commit do PR que já voltou por causa de um conflito. */
  conflito?: string;
};
/** Depois de tantas falhas, a tarefa da fila para de tentar sozinha e aparece para o usuário. */
export const FALHAS = 3;
/** `mexeu` é a data do arquivo: todo comando grava nele. */
export type Registro = Execucao & { mexeu: number };

/** Risco baixo segue sem esperar o sim: só é publicado pelo usuário ou pelo aceite automático que ele ligou. Para risco alto, não basta o sim que veio antes. */
export const liberado = ({ objetivo, risco }: Execucao) => !objetivo || (objetivo.confirmado && !(objetivo.antecipado && risco === "alto")) || (risco === "baixo" && objetivo.texto !== "");

/** O sim que o usuário deu depois de ler o objetivo. */
export function confirmar(e: Execucao, agora: number): void {
  const planejar = e.etapas.find((x) => x.nome === "planejar")!;
  Object.assign(e.objetivo!, { confirmado: true, antecipado: undefined });
  Object.assign(planejar, { estado: "feita", inicio: planejar.inicio ?? agora, fim: agora });
}

/** O PR da tarefa. O número sai da prova da CI, que a skill manda registrar. */
export function prDaProva(e: Execucao): { numero: number; repo?: string } | undefined {
  const [, numero, repo] = e.provas?.map((p) => /\bgh pr (?:checks|view) (\d+)(?:.*--repo[= ]([\w.-]+\/[\w.-]+))?/.exec(p.comando)).findLast(Boolean) ?? [];
  return numero ? { numero: Number(numero), repo } : undefined;
}

export function arquivo(id: string): string {
  if (!/^[a-z0-9-]{1,40}$/.test(id)) throw new Error(`ID inválido: ${id}`);
  return join(PASTA, `${id}.json`);
}
export const ler = (id: string): Execucao => JSON.parse(readFileSync(arquivo(id), "utf8"));
/** Undefined se o registro não existe ou não dá para ler. */
export function lerSeDer(id: string): Execucao | undefined {
  try {
    return ler(id);
  } catch {
    return undefined;
  }
}
/** A tarefa que segura esta, por não estar na branch principal. Sem `estado`, ela não vai entrar sozinha, e por isso vem antes das outras. */
export function esperaPor(e: Execucao): { titulo: string; estado?: string } | undefined {
  const faltam = (e.depois ?? []).map((id) => ({ id, x: lerSeDer(id) })).filter(({ x }) => !x?.aceito)
    .map(({ id, x }) => ({ titulo: x?.titulo ?? id, estado: x?.recusado || x?.estado === "parada" ? undefined : x?.estado }));
  return faltam.find((x) => !x.estado) ?? faltam[0];
}
/** O servidor relê a pasta a cada poucos segundos. Só o arquivo que mudou é aberto de novo. */
const lidas = new Map<string, { versao: string; registro: Registro }>();
/** Da mais nova para a mais antiga, só as que mudaram depois de `desde`. A pasta também guarda arquivos pessoais, que não são execuções. */
export const todas = (desde = 0): Registro[] => (existsSync(PASTA) ? readdirSync(PASTA) : []).filter((f) => /^[a-z0-9]{8}-[a-z0-9]{1,4}\.json$/.test(f))
  .flatMap((f) => {
    try {
      const { mtimeMs: mexeu, size } = statSync(join(PASTA, f)), versao = `${mexeu}-${size}`, lida = lidas.get(f);
      if (mexeu < desde) return [];
      if (lida?.versao === versao) return [lida.registro];
      const registro = { ...ler(basename(f, ".json")), mexeu };
      lidas.set(f, { versao, registro });
      return [registro];
    } catch {
      return []; // Um arquivo ilegível não pode esconder as outras tarefas.
    }
  }).sort((a, b) => b.inicio - a.inicio);
/**
 * Só um comando por vez muda um arquivo: dois ao mesmo tempo perderiam a mudança de um deles.
 * A trava guarda o número do processo. Quem está vivo nunca a perde, e a de quem morreu é tirada por quem chega.
 * Devolve a função que solta a trava. Se o comando falhar, ela se solta na saída do processo.
 * Com `validade`, a trava também vence: o sistema pode dar o número de quem morreu a outro processo.
 */
export function travar(caminho: string, tentativas = 300, validade = Infinity): () => void {
  const trava = `${caminho}.trava`, minha = `${trava}.${process.pid}`;
  mkdirSync(dirname(caminho), { recursive: true });
  writeFileSync(minha, String(process.pid));
  try {
    for (let vez = 1; ; vez++) {
      try {
        linkSync(minha, trava); // Ela já nasce com o número, sem um instante em que pareça não ter dono.
        break;
      } catch (erro) {
        // Sem permissão para escrever, esperar não adianta. No Windows, uma trava que está sendo apagada também recusa por um instante.
        if ((erro as NodeJS.ErrnoException).code !== "EEXIST" && vez >= 10) throw erro;
        const abandonada = semDono(trava, validade);
        if (vez >= (abandonada ? 300 : tentativas)) throw new Error(`Não gravei: outro comando está mudando ${basename(caminho)}. Tente de novo. Se nenhum estiver rodando, apague ${trava}.`);
        if (abandonada) {
          // Tirar também exige trava: quem chegasse atrasado apagaria a de quem acabou de entrar.
          const soltar = travar(trava);
          if (semDono(trava, validade)) remover(trava);
          soltar();
        }
        pausar(100);
      }
    }
  } finally {
    remover(minha);
  }
  const soltar = () => {
    process.off("exit", soltar); // O vigia pega muitas travas sem nunca terminar.
    if (donoDa(trava) === process.pid) remover(trava);
  };
  process.once("exit", soltar);
  return soltar;
}
const pausar = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** O número do processo que pegou a trava, ou zero se ela sumiu. */
function donoDa(trava: string): number {
  try {
    return Number(readFileSync(trava, "utf8"));
  } catch {
    return 0;
  }
}
/** O processo que pegou a trava não existe mais. */
function semDono(trava: string, validade: number): boolean {
  const dono = donoDa(trava);
  try {
    if (dono) process.kill(dono, 0); // O sinal 0 não encerra nada: só pergunta se o processo existe.
    // Quem espera não tem a trava: com o meu número, ela é de outro processo, que já morreu.
    return dono === process.pid || (dono > 0 && Date.now() - statSync(trava).mtimeMs > validade);
  } catch (erro) {
    return (erro as NodeJS.ErrnoException).code === "ESRCH";
  }
}
function remover(caminho: string): void {
  try {
    rmSync(caminho);
  } catch {
    // Outro comando já removeu.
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
/** Lê, muda e grava sem perder o que outro comando gravou no meio. Devolve o que `fazer` devolver. */
export function mudar<T>(id: string, fazer: (e: Execucao) => T): T {
  const soltar = travar(arquivo(id));
  try {
    const e = ler(id), resultado = fazer(e);
    gravar(e);
    return resultado;
  } finally {
    soltar();
  }
}
