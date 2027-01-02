import { isDeepStrictEqual } from "node:util";
import { destino, git, lerPerfil, repositorio, type Permissao } from "./projeto.ts";
import type { Execucao } from "./painel.ts";

type Checagem = { name?: string; context?: string; workflowName?: string; startedAt?: string; conclusion?: string; state?: string };
type ComCi = { headRefOid: string; statusCheckRollup: Checagem[] };
type Pr = ComCi & {
  state: string; isDraft: boolean; isCrossRepository: boolean; baseRefName: string; baseRefOid: string;
  mergeStateStatus: string; reviewDecision: string | null; mergeCommit?: { oid: string };
};

/** Só a última execução de cada checagem conta. Uma checagem obrigatória nunca pode ser pulada. */
export function ciVerde(pr: ComCi, commit: string, obrigatorias: string[] = []): boolean {
  // Tentativas ainda na fila podem não ter data de início. Não herde o verde da rodada anterior.
  if (pr.statusCheckRollup.some((c) => !c.startedAt && !(c.conclusion || c.state))) return false;
  const porData = pr.statusCheckRollup.toSorted((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? ""));
  const ultimas = [...new Map(porData.map((c) => [`${c.workflowName ?? ""}/${c.name ?? c.context}`, c])).values()];
  const resultados = ultimas.map((c) => c.conclusion || c.state);
  return pr.headRefOid === commit && resultados.includes("SUCCESS")
    && resultados.every((r) => r && ["SUCCESS", "SKIPPED", "NEUTRAL"].includes(r))
    && obrigatorias.every((nome) => {
      const iguais = ultimas.filter((c) => (c.name ?? c.context) === nome);
      return iguais.length === 1 && (iguais[0]!.conclusion || iguais[0]!.state) === "SUCCESS";
    });
}

type Gh = (args: string[]) => string;
const campos = "headRefOid,baseRefOid,baseRefName,state,isDraft,isCrossRepository,reviewDecision,mergeStateStatus,statusCheckRollup,mergeCommit";
function lerPr(gh: Gh, repo: string, numero: number): Pr {
  if (!Number.isSafeInteger(numero) || numero < 1) throw new Error("Informe --pr com o número do PR.");
  return JSON.parse(gh(["pr", "view", String(numero), "--repo", `github.com/${repo}`, "--json", campos]));
}

function conferirPerfil(raiz: string, e: Execucao, pasta: string): Permissao {
  const plano = e.entrega;
  if (!plano || plano.destino === "pr" || !plano.permissao) throw new Error("Esta tarefa termina no PR.");
  const perfil = lerPerfil(raiz, pasta);
  if (destino(pasta, perfil, plano.limite) !== plano.destino ||
      !isDeepStrictEqual(perfil?.entrega, plano.permissao) || !plano.permissao.checks?.length) {
    throw new Error("O perfil, o projeto ou a autorização mudou. Não integre.");
  }
  return plano.permissao;
}

// O estado CLEAN sozinho não garante que todas as conversas foram resolvidas.
const consulta = `query($owner:String!, $name:String!, $number:Int!) {
  repository(owner:$owner, name:$name) {
    nameWithOwner defaultBranchRef { name }
    pullRequest(number:$number) {
      headRefOid baseRefOid reviewThreads(first:100) { nodes { isResolved } pageInfo { hasNextPage } }
    }
  }
}`;

/** O painel valida, o coordenador faz o merge com o SHA retornado e sem ignorar proteções. */
export function liberar(raiz: string, e: Execucao, numero: number, gh: Gh) {
  const pasta = e.conferido?.pasta;
  if (!pasta || e.estado !== "andando" || e.entrega?.merge || !["baixo", "normal"].includes(e.risco ?? "")) {
    throw new Error("Só uma tarefa ativa, medida e de risco baixo ou normal pode integrar.");
  }
  const { repositorio: repo, checks } = conferirPerfil(raiz, e, pasta);
  const commit = git(pasta, "rev-parse", "HEAD");
  if (!commit || git(pasta, "status", "--porcelain") !== "") throw new Error("A worktree precisa estar limpa.");
  if (!e.objetivo?.criterios.length || e.objetivo.criterios.some((c) => !c.prova || c.commit !== commit) ||
      e.teste?.commit !== commit || e.acesso && e.acesso !== "pronto") throw new Error("Refaça as provas e o teste final no último commit.");
  if (e.etapas.some((x) => x.nome === "entregar" ? !["andando", "espera"].includes(x.estado) : x.estado !== "feita") ||
      e.achados.some((a) => a.estado === "aberto")) {
    throw new Error("Conclua as etapas e resolva os achados abertos.");
  }
  const construtora = e.etapas.find((x) => x.nome === "construir")?.ia;
  const revisao = e.chamadas?.findLast((x) => x.papel === "revisar");
  if (!construtora || !revisao || revisao.commit !== commit || revisao.ia === construtora ||
      e.chamadas?.some((x) => x.etapa === "construir" && x.ia === revisao.ia)) {
    throw new Error("Falta revisão independente do último commit.");
  }
  const pr = lerPr(gh, repo, numero);
  if (pr.state !== "OPEN" || pr.isDraft !== false || pr.isCrossRepository !== false || pr.mergeStateStatus !== "CLEAN" ||
      (pr.reviewDecision && pr.reviewDecision !== "APPROVED")) throw new Error("PR sem condições de merge. Confira revisões e conflitos.");
  if (!ciVerde(pr, commit, checks)) throw new Error("CI obrigatória incompleta ou de outro commit.");
  const [owner, name] = repo.split("/");
  const { data, errors } = JSON.parse(gh(["api", "graphql", "--hostname", "github.com", "-f", `query=${consulta}`,
    "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${numero}`]));
  const remoto = data?.repository, atual = remoto?.pullRequest, conversas = atual?.reviewThreads;
  if (errors || remoto?.nameWithOwner?.toLowerCase() !== repo || atual?.headRefOid !== commit || atual.baseRefOid !== pr.baseRefOid ||
      remoto.defaultBranchRef?.name !== pr.baseRefName || e.conferido!.base !== `origin/${pr.baseRefName}` ||
      git(pasta, "rev-parse", e.conferido!.base) !== pr.baseRefOid || git(pasta, "merge-base", pr.baseRefOid, commit) !== pr.baseRefOid) {
    throw new Error("Base ou PR mudou. Atualize a branch e revalide.");
  }
  if (conversas?.pageInfo?.hasNextPage !== false || !conversas.nodes.every((x: { isResolved: boolean }) => x.isResolved === true)) {
    throw new Error("Há conversas de revisão abertas ou sem conferência.");
  }
  return { pr: numero, commit, base: pr.baseRefName };
}

export function confirmarMerge(raiz: string, e: Execucao, gh: Gh): string {
  const plano = e.entrega, alvo = plano?.liberado;
  if (!plano || !alvo || plano.merge || !plano.permissao || repositorio(plano.pasta) !== plano.permissao.repositorio) {
    throw new Error("Sem merge liberado para conferir neste projeto.");
  }
  const perfil = conferirPerfil(raiz, e, plano.pasta);
  const pr = lerPr(gh, perfil.repositorio, alvo.pr);
  if (pr.state !== "MERGED" || pr.headRefOid !== alvo.commit || pr.baseRefName !== alvo.base || !pr.mergeCommit?.oid) {
    throw new Error("O GitHub não confirmou o merge liberado.");
  }
  return pr.mergeCommit.oid;
}
