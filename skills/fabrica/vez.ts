import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createServer, type Server } from "node:net";

const PORTA = Number(process.env["FABRICA_VEZ"] ?? 4871);
const ESPERA_MAXIMA = 30 * 60_000;

/**
 * Um trabalho pesado por vez nesta máquina. A trava é uma porta local: só um processo consegue ocupá-la,
 * e o sistema a solta sozinho quando ele termina. Uma trava em arquivo ficaria presa.
 */
export async function pegarVez(comando: string, limite = ESPERA_MAXIMA, porta = PORTA): Promise<Server> {
  const inicio = Date.now();
  for (let avisou = false; ; avisou = true) {
    const trava = createServer();
    const pegou = await new Promise<boolean>((pronto, falhou) => {
      trava.once("error", (erro: NodeJS.ErrnoException) => (erro.code === "EADDRINUSE" ? pronto(false) : falhou(erro)));
      trava.listen({ port: porta, host: "127.0.0.1", exclusive: true }, () => pronto(true));
    });
    if (pegou) return trava.unref();
    if (Date.now() - inicio >= limite) throw new Error(`Outro trabalho pesado ocupa esta máquina há mais de ${Math.round(limite / 60_000)} min. Não rodei: ${comando}`);
    if (!avisou) console.error("Esperando a vez: outro trabalho pesado está rodando nesta máquina.");
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/** Com `herdar`, o shell do comando recebe esse descritor aberto, e só o solta quando o comando terminar. */
export function executar(comando: string, saida: "inherit" | "pipe", herdar?: number): SpawnSyncReturns<string> {
  return spawnSync(comando, { shell: true, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: [saida, saida, saida, ...(herdar === undefined ? [] : [herdar])] });
}

export async function naVez(comando: string, saida: "inherit" | "pipe"): Promise<SpawnSyncReturns<string>> {
  const trava = await pegarVez(comando);
  try {
    // O Windows não passa a porta adiante: lá, matar só este processo libera a vez antes de o trabalho acabar.
    const fd: number | undefined = process.platform === "win32" ? undefined : (trava as any)._handle?.fd;
    if (fd === undefined || fd < 0) return executar(comando, saida);
    // Quem segura a porta é o shell. O comando roda sem ela, para um servidor deixado em segundo plano não prendê-la.
    return executar(`(\n${comando}\n) 3>&-`, saida, fd);
  } finally {
    trava.close();
  }
}
