import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { argumentos, citar, escolher, type Config } from "./fabrica.ts";

const config: Config = JSON.parse(readFileSync(join(import.meta.dirname, "skills", "fabrica", "papeis.json"), "utf8"));

test("sem escolha, usa a primeira opção do papel", () => {
  assert.equal(escolher(config, { papel: "construir" }).ia, "claude");
});

test("dá para começar pelo Gemini e trocar modelo e esforço", () => {
  assert.equal(escolher(config, { papel: "construir", ia: "gemini" }).modelo, "gemini-4-neon");
  assert.deepEqual(escolher(config, { papel: "construir", ia: "gemini", modelo: "gemini-4-carbon", esforco: "low" }), {
    ia: "gemini", modelo: "gemini-4-carbon", esforco: "low",
  });
});

test("o revisor nunca é a IA que construiu", () => {
  for (const autor of Object.keys(config.ias)) {
    assert.notEqual(escolher(config, { papel: "revisar", autor }).ia, autor);
    assert.throws(() => escolher(config, { papel: "revisar", autor, ia: autor }), /outra IA/);
  }
  assert.throws(() => escolher(config, { papel: "revisar" }), /--autor/);
});

test("recusa papel, IA ou combinação inválida", () => {
  assert.throws(() => escolher(config, { papel: "x" }), /Papel desconhecido/);
  assert.throws(() => escolher(config, { papel: "construir", ia: "grok" }), /IA desconhecida/);
  assert.throws(() => escolher(config, { papel: "construir", modelo: "gpt-6.2-sol" }), /exige --ia/);
});

test("todo papel tem as três IAs, e cada uma usa a própria opção de esforço", () => {
  for (const papel of Object.keys(config.papeis)) {
    for (const [ia, { opcaoEsforco }] of Object.entries(config.ias)) {
      const autor = Object.keys(config.ias).find((outra) => outra !== ia);
      const escolha = escolher(config, { papel, ia, autor });
      assert.ok(argumentos(config, escolha, "C:/p").includes(`${opcaoEsforco}=${escolha.esforco}`));
    }
  }
});

test("recusa caracteres que o cmd.exe interpretaria", () => {
  assert.equal(citar("C:\\Meus Projetos\\app"), '"C:\\Meus Projetos\\app"');
  for (const ruim of ['a"b', "a&b", "%PATH%", "a\nb"]) assert.throws(() => citar(ruim), /não permitido/);
});
