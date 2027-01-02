import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { argumentos, citar } from "./fabrica.ts";
import { escolher, lerConfig, riscoMinimo, type Config } from "./skills/fabrica/equipe.ts";

const config: Config = JSON.parse(readFileSync(join(import.meta.dirname, "skills", "fabrica", "papeis.json"), "utf8"));

test("sem escolha, usa a primeira opção do papel", () => {
  assert.deepEqual(escolher(config, { papel: "construir" }), { ia: "claude", modelo: "claude-opus-5-6", esforco: "high" });
});

test("papéis pessoais de uma versão anterior: diz o que falta, sem trazer de volta uma IA que o usuário tirou", () => {
  const pasta = mkdtempSync(join(tmpdir(), "fabrica-papeis-")), { refinar, testar, ...antigos } = lerConfig(pasta).papeis;
  writeFileSync(join(pasta, "papeis.json"), JSON.stringify({ ...lerConfig(pasta), papeis: antigos }));
  assert.throws(() => lerConfig(pasta), /versão anterior e não tem: refinar, testar/);
  rmSync(pasta, { recursive: true });
});

test("dá para começar pelo Gemini e trocar modelo e esforço", () => {
  assert.equal(escolher(config, { papel: "construir", ia: "gemini" }).modelo, "gemini-helium");
  assert.deepEqual(escolher(config, { papel: "construir", ia: "gemini", modelo: "gemini-4-hydrogen", esforco: "low" }), {
    ia: "gemini", modelo: "gemini-4-hydrogen", esforco: "low",
  });
});

test("o revisor nunca é a IA que construiu", () => {
  for (const autor of Object.keys(config.ias)) {
    assert.notEqual(escolher(config, { papel: "revisar", impedidas: [autor] }).ia, autor);
    assert.throws(() => escolher(config, { papel: "revisar", impedidas: [autor], ia: autor }), /outra IA/);
  }
});

test("a força acompanha o risco, menos nos papéis econômicos", () => {
  const esforco = (papel: string, risco: "baixo" | "normal" | "alto") => escolher(config, { papel, risco }).esforco;
  assert.deepEqual([esforco("revisar", "baixo"), esforco("revisar", "normal"), esforco("revisar", "alto")], ["medium", "high", "xhigh"]);
  assert.equal(esforco("rotina", "alto"), "medium");
});

test("varia a IA a cada chamada, respeita quem está ligado e deixa o Grok de reserva", () => {
  const revisar = (chamadas: string[], disponiveis?: string[]) => escolher(config, { papel: "revisar", impedidas: ["gemini"], chamadas, disponiveis }).ia;
  assert.equal(revisar([]), "codex");
  assert.equal(revisar(["codex"]), "claude");
  assert.equal(revisar(["codex"], ["codex", "cursor"]), "grok", "melhor a reserva do que repetir");
  assert.equal(revisar([], ["antigravity", "cursor"]), "grok");
  assert.throws(() => revisar([], ["antigravity"]), /Nenhuma IA disponível/);
});

test("fora da revisão, a reserva só entra quando as principais caem", () => {
  for (const papel of Object.keys(config.papeis).filter((nome) => nome !== "revisar")) {
    const principais = config.papeis[papel]!.opcoes.map((o) => o.ia).filter((ia) => !config.ias[ia]!.reserva);
    assert.notEqual(escolher(config, { papel, chamadas: [...principais, ...principais] }).ia, "grok", papel);
    assert.equal(escolher(config, { papel, disponiveis: ["cursor"] }).ia, "grok", papel);
  }
  // Duas reservas: segue a ordem do papel, e a segunda cobre a queda da primeira.
  const opcoes = ["codex", "grok", "claude"].map((ia) => config.papeis["testar"]!.opcoes.find((o) => o.ia === ia)!);
  const claudeReserva: Config = {
    ...config, ias: { ...config.ias, claude: { ...config.ias["claude"]!, reserva: true } },
    papeis: { ...config.papeis, testar: { ...config.papeis["testar"]!, opcoes } },
  };
  const testar = (...disponiveis: string[]) => escolher(claudeReserva, { papel: "testar", chamadas: ["codex"], disponiveis }).ia;
  assert.deepEqual([testar("codex", "cursor", "claudeAgent"), testar("cursor", "claudeAgent"), testar("claudeAgent")], ["codex", "grok", "claude"]);
  assert.equal(escolher(claudeReserva, { papel: "testar", chamadas: ["grok"], disponiveis: ["cursor", "claudeAgent"] }).ia, "grok", "não alterna entre reservas");
});

test("o risco mínimo vem da mudança real", () => {
  const risco = (arquivo: string, linhas = 5, sensiveis?: string[]) => riscoMinimo([{ arquivo, linhas }], sensiveis).risco;
  for (const a of ["src/auth/token.ts", "src/LoginForm.tsx", "src/autenticação.ts", "src/Permissões.tsx", "db/migrations/001.sql", ".github/workflows/ci.yml", "api/checkout.py"]) assert.equal(risco(a), "alto", a);
  for (const a of ["src/Botao.tsx", "src/author.ts", "docs/login.md"]) assert.equal(risco(a), "baixo", a);
  assert.equal(risco("src/Tela.tsx", 200), "normal");
  assert.equal(risco("src/Tela.test.tsx", 200), "baixo");
  assert.equal(risco("motor/video.rs", 5, ["motor/"]), "alto");
  assert.equal(risco("src/creditos.ts", 5, ["créditos"]), "alto");
  const novo = (arquivo: string) => riscoMinimo([{ arquivo, linhas: 5 }], ["motor/"], true).risco;
  assert.deepEqual([".github/workflows/ci.yml", "Dockerfile", ".github/CODEOWNERS", "src/auth/token.ts", "motor/video.rs", "src/a.ts"].map(novo), ["normal", "normal", "alto", "alto", "alto", "baixo"], "em projeto novo, criar a CI não é risco alto");
  assert.deepEqual([".github/workflows/ci.yml", ".github/CODEOWNERS"].map((arquivo) => risco(arquivo, 1)), ["alto", "alto"]);
});

test("recusa papel, IA ou combinação inválida", () => {
  assert.throws(() => escolher(config, { papel: "x" }), /Papel desconhecido/);
  assert.throws(() => escolher(config, { papel: "construir", ia: "x" }), /IA desconhecida/);
  assert.throws(() => escolher(config, { papel: "construir", modelo: "gpt-6.2-sol" }), /exige --ia/);
});

test("todo papel tem as três IAs principais, e cada uma usa a própria opção de esforço", () => {
  for (const papel of Object.keys(config.papeis)) {
    for (const [ia, { opcaoEsforco, reserva }] of Object.entries(config.ias)) {
      if (reserva) continue;
      const escolha = escolher(config, { papel, ia });
      assert.ok(argumentos(config, escolha, "C:/p").includes(`${opcaoEsforco}=${escolha.esforco}`));
    }
  }
});

test("recusa caracteres que o cmd.exe interpretaria", () => {
  assert.equal(citar("C:\\Meus Projetos\\app"), '"C:\\Meus Projetos\\app"');
  for (const ruim of ['a"b', "a&b", "%PATH%", "a\nb"]) assert.throws(() => citar(ruim), /não permitido/);
});
