import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const RISCOS = ["baixo", "normal", "alto"] as const;
export type Risco = (typeof RISCOS)[number];
type Opcao = { ia: string; modelo: string; esforco?: string };
type Papel = { prompt: string; etapa: string; outraIa?: boolean; opcoes: Opcao[] };
export type Config = {
  ias: Record<string, { provider: string; opcaoEsforco: string; reserva?: boolean }>;
  esforcoPorRisco: Record<Risco, string>;
  papeis: Record<string, Papel>;
};
export type Escolha = { ia: string; modelo: string; esforco: string };
export type Pedido = {
  papel: string; risco?: Risco; ia?: string; modelo?: string; esforco?: string;
  /** IAs que não podem fazer este papel, por já terem feito o trabalho que ele confere. */
  impedidas?: string[];
  /** Provedores que o T3 diz estarem prontos. Sem isso, todos valem. */
  disponiveis?: string[];
  /** IAs já chamadas para este papel. A menos usada vai primeiro. */
  chamadas?: string[];
  /** Usar outra IA vale mais do que poupar a reserva. */
  variar?: boolean;
};

/** O arquivo pessoal, se existir, substitui o da skill e sobrevive às atualizações. */
export function lerConfig(pastaPessoal: string): Config {
  const pessoal = join(pastaPessoal, "papeis.json"), padrao = join(import.meta.dirname, "papeis.json");
  const ler = (caminho: string): Config => JSON.parse(readFileSync(caminho, "utf8"));
  if (!existsSync(pessoal)) return ler(padrao);
  const config = ler(pessoal), faltam = Object.keys(ler(padrao).papeis).filter((papel) => !config.papeis[papel]);
  // Não completa sozinho: o padrão poderia trazer de volta uma IA que o usuário tirou.
  if (faltam.length) throw new Error(`${pessoal} é de uma versão anterior e não tem: ${faltam.join(", ")}. Copie esses papéis de ${padrao}, com as IAs que o usuário escolheu.`);
  return config;
}

export function escolher(config: Config, p: Pedido): Escolha {
  const papel = config.papeis[p.papel];
  if (!papel) throw new Error(`Papel desconhecido: ${p.papel}. Use: ${Object.keys(config.papeis).join(", ")}`);
  for (const ia of [p.ia, ...(p.impedidas ?? [])]) {
    if (ia !== undefined && !config.ias[ia]) throw new Error(`IA desconhecida: ${ia}. Use: ${Object.keys(config.ias).join(", ")}`);
  }
  if (p.modelo && !p.ia) throw new Error("--modelo exige --ia.");
  const impedidas = papel.outraIa ? p.impedidas ?? [] : [];
  if (p.ia && impedidas.includes(p.ia)) throw new Error(`${p.ia} já trabalhou nisto. Para ${p.papel}, precisa ser outra IA.`);

  const vezes = (ia: string) => (p.chamadas ?? []).filter((c) => c === ia).length;
  // A reserva perde para quem ainda não foi chamado, mas ganha de repetir a mesma IA.
  const uso = (ia: string) => vezes(ia) + (config.ias[ia]?.reserva ? 0.5 : 0);
  const podem = papel.opcoes
    .filter((o) => (!p.ia || o.ia === p.ia) && !impedidas.includes(o.ia))
    .filter((o) => !p.disponiveis || p.disponiveis.includes(config.ias[o.ia]?.provider ?? ""));
  // Na revisão, outro olhar vale mais do que repetir a IA. No resto, a reserva espera as principais caírem.
  const variam = p.variar || p.papel === "revisar" ? podem : podem.filter((o) => !config.ias[o.ia]?.reserva);
  const opcao = variam.sort((a, b) => uso(a.ia) - uso(b.ia))[0] ?? podem[0];
  if (!opcao) throw new Error(`Nenhuma IA disponível para ${p.papel}${impedidas.length ? ` além de ${impedidas.join(", ")}` : ""}.`);
  return { ia: opcao.ia, modelo: p.modelo ?? opcao.modelo, esforco: p.esforco ?? opcao.esforco ?? config.esforcoPorRisco[p.risco ?? "normal"] };
}

const SENSIVEL = /(^|[/_.-])(auth|authn|authz|authenti\w+|authori[sz]\w+|autentic\w+|login|logout|oauth|sessions?|sess(ao|oes)|passwords?|senhas?|permiss\w+|payments?|pagamentos?|billing|cobranca|checkout|stripe|secrets?|migrations?|migracoes|deploy\w*)(?=[/_.-]|$)|^\.github\/(?!workflows\/)|\.(sql|prisma|tf)$/i;
/** Muda o que a CI roda ou o que vai ao ar. Em projeto novo ainda não há o que quebrar, mas o usuário precisa ter pedido. */
const PUBLICACAO = /^\.github\/workflows\/|(^|\/)(Dockerfile|docker-compose)/i;
const TESTE = /(^|[/_.-])(tests?|specs?|__tests__|e2e|fixtures|snapshots)(?=[/_.-]|$)/i;
const GERADO = /(^|\/)(package-lock\.json|[\w-]+\.lock|pnpm-lock\.yaml|go\.sum)$/;
const LINHAS_BAIXO = 60;
const ARQUIVOS_BAIXO = 4;

/** O menor risco que a mudança real permite. Serve para a IA não chamar de simples o que não é. */
export function riscoMinimo(mudancas: { arquivo: string; linhas: number }[], sensiveis: string[] = [], projetoNovo = false): { risco: Risco; motivo: string } {
  // "autenticação" e "permissões" precisam casar com a lista, que não tem acento.
  const simples = (texto: string) => texto.normalize("NFD").replace(/\p{M}/gu, "");
  const sensivel = mudancas.find(({ arquivo }) => !/\.md$/i.test(arquivo)
    && (SENSIVEL.test(simples(arquivo).replace(/([a-z\d])([A-Z])/g, "$1-$2")) || (!projetoNovo && PUBLICACAO.test(arquivo)) || sensiveis.some((s) => simples(arquivo).toLowerCase().includes(simples(s).toLowerCase()))));
  if (sensivel) return { risco: "alto", motivo: `mexe em área sensível: ${sensivel.arquivo}` };
  const publica = mudancas.find(({ arquivo }) => PUBLICACAO.test(arquivo));
  if (publica) return { risco: "normal", motivo: `projeto novo, com ${publica.arquivo}` };
  const codigo = mudancas.filter(({ arquivo }) => !TESTE.test(arquivo) && !GERADO.test(arquivo));
  const linhas = codigo.reduce((soma, m) => soma + m.linhas, 0);
  if (linhas > LINHAS_BAIXO || codigo.length > ARQUIVOS_BAIXO) return { risco: "normal", motivo: `${linhas} linhas em ${codigo.length} arquivo(s), fora os testes` };
  return { risco: "baixo", motivo: "mudança pequena, fora de área sensível" };
}

export const maior = (a: Risco, b: Risco): Risco => (RISCOS.indexOf(a) >= RISCOS.indexOf(b) ? a : b);
