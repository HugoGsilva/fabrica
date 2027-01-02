import { createServer } from "node:net";

const PORTA = Number(process.env["FABRICA_VEZ"] ?? 4871);
const ESPERA_MAXIMA = 30 * 60_000;

/**
 * Um trabalho pesado por vez nesta máquina. A trava é uma porta local: só um processo consegue ocupá-la,
 * e o sistema a solta sozinho se ele morrer. Uma trava em arquivo ficaria presa.
 */
export async function pegarVez(comando: string, limite = ESPERA_MAXIMA, porta = PORTA): Promise<() => void> {
  const inicio = Date.now();
  for (let avisou = false; ; avisou = true) {
    const trava = createServer();
    const pegou = await new Promise<boolean>((pronto, falhou) => {
      trava.once("error", (erro: NodeJS.ErrnoException) => (erro.code === "EADDRINUSE" ? pronto(false) : falhou(erro)));
      trava.listen({ port: porta, host: "127.0.0.1", exclusive: true }, () => pronto(true));
    });
    if (pegou) {
      trava.unref();
      return () => void trava.close();
    }
    if (Date.now() - inicio >= limite) throw new Error(`Outro trabalho pesado ocupa esta máquina há mais de ${Math.round(limite / 60_000)} min. Não rodei: ${comando}`);
    if (!avisou) console.error("Esperando a vez: outro trabalho pesado está rodando nesta máquina.");
    await new Promise((r) => setTimeout(r, 1000));
  }
}
