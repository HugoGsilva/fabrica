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
  const nomes = [projeto, ...projeto.split(/[-_.\s]+/).filter((parte) => parte.length > 4)].map((nome) => [nome, "<projeto>"] as const);
  for (const [nome, troca] of [...nomes, [userInfo().username, "<usuário>"] as const]) {
    if (nome.length > 2) limpo = limpo.replace(new RegExp(nome.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), troca);
  }
  return limpo;
}
