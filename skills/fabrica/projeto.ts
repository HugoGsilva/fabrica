import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { travar } from "./registro.ts";

/** O que existe para testar e entregar neste projeto. Fica só nesta máquina e nunca guarda segredo. */
export type Perfil = {
  ambientes?: string[]; sensiveis?: string[]; observacoes?: string[];
  /** Maior risco que a fábrica aceita sem perguntar, por repositório. Sem isso, todo merge espera o usuário. */
  aceitar?: Record<string, Limite>;
};
export const LIMITES = ["baixo", "normal"] as const;
export type Limite = (typeof LIMITES)[number];

export function git(pasta: string, ...args: string[]): string | undefined {
  const r = spawnSync("git", ["-C", pasta, ...args], { encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
  return r.status === 0 ? r.stdout.trim() : undefined;
}

/** A branch principal do repositório remoto, que nem sempre se chama main. */
export function basePadrao(pasta: string): string {
  return git(pasta, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")
    ?? ["origin/main", "origin/master"].find((ref) => git(pasta, "rev-parse", "--verify", "--quiet", ref) !== undefined)
    ?? "origin/main";
}

/** A branch ainda não tem código: só texto, imagem, licença e ajustes do git. */
export function semCodigo(pasta: string, ref: string): boolean {
  const arquivos = git(pasta, "ls-tree", "-r", "-z", "--name-only", ref)?.split("\0").filter(Boolean);
  return arquivos?.every((a) => /(^|\/)(LICENSE|\.git\w+)$|\.(md|txt|svg|png|jpe?g|webp|ico)$/i.test(a)) ?? false;
}

/** O endereço remoto identifica o projeto, então todas as worktrees dele usam o mesmo perfil. */
export function chaveDoProjeto(pasta: string): string {
  const remoto = git(pasta, "remote", "get-url", "origin");
  const nome = remoto ? remoto.replace(/\.git\/?$/, "").split(/[/:\\]/).filter(Boolean).slice(-2).join("-") : basename(resolve(pasta));
  return nome.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
}

/** A pasta do repositório, mesmo quando se parte de uma worktree dele. */
export function pastaPrincipal(pasta: string): string {
  const comum = git(pasta, "rev-parse", "--path-format=absolute", "--git-common-dir");
  return resolve(comum ? dirname(comum) : pasta);
}

/** Nome para mostrar, e para esconder no relato público. A pasta de uma worktree tem nome sorteado, então vale o do repositório. */
export function nomeDoProjeto(pasta: string): string {
  const remoto = git(pasta, "remote", "get-url", "origin")?.replace(/\.git\/?$/, "").split(/[/:\\]/).filter(Boolean).at(-1);
  return remoto ?? basename(pastaPrincipal(pasta));
}

/** O `dono/nome` no GitHub. Autoriza o merge, então vem do endereço escrito em `origin`, e não da chave do perfil, que pode se repetir. */
export function repositorio(pasta: string): string | undefined {
  const endereco = git(pasta, "config", "--get", "remote.origin.url") ?? "";
  const [, dono, nome] = /^(?:https:\/\/(?:[^/@]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/]|ssh:\/\/git@ssh\.github\.com:443\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(endereco) ?? [];
  return dono && nome ? `${dono}/${nome}`.toLowerCase() : undefined;
}

/** O perfil é um arquivo editável: só vale o limite conhecido, no repositório em que o usuário ligou. */
export function limiteDeAceite(perfil: Perfil | undefined, repo: string | undefined): Limite | undefined {
  return repo === undefined ? undefined : LIMITES.find((l) => l === perfil?.aceitar?.[repo]);
}

const arquivo = (raiz: string, pasta: string) => join(raiz, "projetos", `${chaveDoProjeto(pasta)}.json`);

export function lerPerfil(raiz: string, pasta: string): Perfil | undefined {
  const caminho = arquivo(raiz, pasta);
  return existsSync(caminho) ? JSON.parse(readFileSync(caminho, "utf8")) : undefined;
}

/** Lê e grava com trava: dois comandos ao mesmo tempo poderiam religar um aceite desligado ou perder uma área sensível. */
export function mudarPerfil(raiz: string, pasta: string, mudar: (atual: Perfil) => Perfil): void {
  const caminho = arquivo(raiz, pasta), soltar = travar(caminho);
  try {
    const atual = lerPerfil(raiz, pasta) ?? {};
    writeFileSync(caminho, `${JSON.stringify({ ...atual, ...mudar(atual) }, null, 2)}\n`);
  } finally {
    soltar();
  }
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
