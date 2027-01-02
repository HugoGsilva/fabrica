import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

/** O que existe para testar e entregar neste projeto. Fica só nesta máquina e nunca guarda segredo. */
export type Perfil = {
  ambientes?: string[]; sensiveis?: string[]; observacoes?: string[];
  login?: string;
  entrega?: Permissao;
};
export const LIMITES = ["pr", "merge", "producao"] as const;
export type Limite = typeof LIMITES[number];
export type Permissao = {
  repositorio: string; autonomia: Limite; deploy: "automatico" | "separado" | "nenhum"; checks: string[];
};

/** Só o endereço público do formulário. A sessão pertence ao navegador. */
export function loginPublico(texto: string): string {
  const url = new URL(texto);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || /[?#]/.test(texto)) {
    throw new Error("Use o endereço público do login, sem credenciais, parâmetros ou fragmento.");
  }
  return url.href;
}

/** A chave do arquivo perde pontuação. Uma autorização exige a identidade completa. */
export function repositorio(pasta: string): string | undefined {
  const origem = git(pasta, "remote", "get-url", "origin") ?? "";
  return /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(origem)?.[1]?.toLowerCase();
}

export function fabrica(pasta: string, repo: string): boolean {
  return repo === "hugogsilva/fabrica" || existsSync(join(pasta, "skills", "fabrica", "SKILL.md"));
}

export function permissao(pasta: string, autonomia: Limite, deploy: string | undefined, checks: string[]): Permissao {
  const repo = repositorio(pasta);
  if (autonomia === "pr") return { repositorio: repo ?? "", autonomia, deploy: "nenhum", checks: [] };
  if (!repo) throw new Error("A integração automática exige origin no GitHub.");
  if (fabrica(pasta, repo)) throw new Error("Só uma pessoa pode aprovar e integrar mudanças na Fábrica.");
  if (deploy !== "automatico" && deploy !== "separado" && deploy !== "nenhum") {
    throw new Error("Informe como o projeto publica com --deploy automatico|separado|nenhum.");
  }
  if (autonomia === "merge" && deploy === "automatico") throw new Error("O merge publica. Sem permissão para produção, mantenha só PR.");
  if (autonomia === "producao" && deploy === "nenhum") throw new Error("Projeto sem deploy. Use --autonomia merge.");
  if (!checks.length || checks.some((c) => !c.trim())) throw new Error("Liste as checagens obrigatórias com --check.");
  return { repositorio: repo, autonomia, deploy, checks: checks.map((c) => c.trim()) };
}

/** O pedido só pode reduzir a autorização salva. Sem perfil ou origem confiável, para no PR. */
export function destino(pasta: string, perfil: Perfil | undefined, limite: Limite): Limite {
  const p = perfil?.entrega;
  if (!p || limite === "pr" || !p.repositorio || p.repositorio !== repositorio(pasta) || fabrica(pasta, p.repositorio)) return "pr";
  if (p.autonomia === "producao" && limite === "producao" && ["automatico", "separado"].includes(p.deploy)) return "producao";
  if (["producao", "merge"].includes(p.autonomia) && ["separado", "nenhum"].includes(p.deploy)) return "merge";
  return "pr";
}

export function git(pasta: string, ...args: string[]): string | undefined {
  const r = spawnSync("git", ["-C", pasta, ...args], { encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout.trim() : undefined;
}

/** A branch principal do repositório remoto, que nem sempre se chama main. */
export function basePadrao(pasta: string): string {
  return git(pasta, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")
    ?? ["origin/main", "origin/master"].find((ref) => git(pasta, "rev-parse", "--verify", "--quiet", ref) !== undefined)
    ?? "origin/main";
}

/** O endereço remoto identifica o projeto, então todas as worktrees dele usam o mesmo perfil. */
export function chaveDoProjeto(pasta: string): string {
  const remoto = git(pasta, "remote", "get-url", "origin");
  const nome = remoto ? remoto.replace(/\.git\/?$/, "").split(/[/:\\]/).filter(Boolean).slice(-2).join("-") : basename(resolve(pasta));
  return nome.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
}

const arquivo = (raiz: string, pasta: string) => join(raiz, "projetos", `${chaveDoProjeto(pasta)}.json`);

export function lerPerfil(raiz: string, pasta: string): Perfil | undefined {
  const caminho = arquivo(raiz, pasta);
  return existsSync(caminho) ? JSON.parse(readFileSync(caminho, "utf8")) : undefined;
}

export function gravarPerfil(raiz: string, pasta: string, novo: Perfil): void {
  const caminho = arquivo(raiz, pasta);
  mkdirSync(join(raiz, "projetos"), { recursive: true });
  writeFileSync(caminho, `${JSON.stringify({ ...lerPerfil(raiz, pasta), ...novo }, null, 2)}\n`);
}

/** O que dá para descobrir lendo o repositório, para não perguntar ao usuário. */
export function detectar(pasta: string): string[] {
  const fluxos = join(pasta, ".github", "workflows");
  const textos = existsSync(fluxos) ? readdirSync(fluxos).filter((f) => /\.ya?ml$/.test(f)).map((f) => readFileSync(join(fluxos, f), "utf8")) : [];
  const junto = textos.join("\n");
  const sistemas = [["Linux", /ubuntu|linux/i], ["macOS", /macos/i], ["Windows", /windows/i]] as const;
  const naCi = sistemas.filter(([, busca]) => busca.test(junto)).map(([nome]) => nome);
  return [
    textos.length ? `CI: ${textos.length} workflow(s) do GitHub, citando ${naCi.join(", ") || "nenhum sistema"}` : "CI: nenhum workflow do GitHub",
    ...(/self-hosted/.test(junto) ? ["CI usa máquina própria (self-hosted)"] : []),
    ...(/deploy/i.test(junto) ? ["Algum workflow cita deploy: veja o que o dispara antes de dar push"] : []),
    ...(readdirSync(pasta).some((f) => /^(docker-)?compose.*\.ya?ml$|^Dockerfile/i.test(f)) ? ["Tem Docker"] : []),
  ];
}
