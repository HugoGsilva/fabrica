import { userInfo } from "node:os";

/** Esconde os formatos mais comuns de credencial. Não substitui o cuidado de não imprimi-las. */
export function ocultar(texto: string): string {
  return texto
    .replace(/\b(sk-|ghp_|gho_|ghs_|github_pat_|xox[abp]-|AKIA|AIza)[\w-]{8,}/g, "$1***")
    .replace(/\b(bearer|basic)\s+[\w.~+/-]{8,}=*/gi, "$1 ***")
    .replace(/(:\/\/[^\s:@/]*:)[^\s@/]+@/g, "$1***@")
    // Entre aspas, o valor inteiro. Sem aspas, só o que parece senha, para não apagar frase nem contagem de testes.
    .replace(/((?:senha|password|secret|token|api_?key)["']?\s*[=:]\s*)(?:"(?:\\.|[^"\\\n]){3,}"|'(?:\\.|[^'\\\n]){3,}'|["']?[^\s"']{6,}|["']?(?=[^\s"']*\d)[^\s"']{4,})/gi, "$1***")
    // Colado no sinal de igual é atribuição: esconde qualquer tamanho.
    .replace(/((?:senha|password|secret|token|api_?key)=)["']?[^\s"'=>][^\s"']*/gi, "$1***");
}

/** Devolve as aspas que o shell tirou, para o argumento chegar inteiro ao comando. */
export function citar(arg: string): string {
  if (/^[\w@+=:,./-]+$/.test(arg)) return arg;
  if (process.platform !== "win32") return `'${arg.replaceAll("'", "'\\''")}'`;
  const variavel = /%([^%]+)%/.exec(arg)?.[1];
  if (variavel && process.env[variavel] !== undefined) throw new Error(`O Windows trocaria %${variavel}% pelo valor da variável. Passe o comando inteiro entre aspas ou evite esse texto.`);
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
}

/** Palavras que aparecem em nome de projeto e não identificam nenhum. */
const GENERICAS = new Set(["api", "app", "web", "site", "front", "back", "core", "main", "demo", "test", "docs", "admin", "server", "client", "the"]);
/** Tira o que costuma identificar o projeto ou a pessoa. Não substitui a leitura do texto antes de publicar. */
export function anonimizar(texto: string, projeto: string): string {
  let limpo = ocultar(texto)
    .replace(/\bhttps?:\/\/\S+/gi, "<link>")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "<email>")
    .replace(/\b[a-z]:[\\/][^\n"'`]*/gi, "<caminho>")
    .replace(/(^|[\s"'`(])~?(?:\/[\w.@-]+){2,}\/?/g, "$1<caminho>")
    .replace(/\b(?:[\w.@-]+\/)+[\w.-]+\.[a-z]{1,5}\b(?::\d+)?/gi, "<arquivo>")
    .replace(/#\d+/g, "#N")
    .replace(/\b[0-9a-f]{7,40}\b/g, "<commit>");
  // O texto costuma citar só uma parte do nome: "Loja", e não "loja-web".
  const nomes = [projeto, ...projeto.split(/[-_.\s]+/).filter((parte) => !GENERICAS.has(parte.toLowerCase()))].map((nome) => [nome, "<projeto>"] as const);
  for (const [nome, troca] of [...nomes, [userInfo().username, "<usuário>"] as const]) {
    if (nome.length < 3) continue;
    // Nome curto só conta como palavra inteira: "pay" não pode apagar parte de "payload".
    const borda = nome.length > 4 ? "" : "\\b";
    limpo = limpo.replace(new RegExp(`${borda}${nome.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${borda}`, "gi"), troca);
  }
  return limpo;
}
