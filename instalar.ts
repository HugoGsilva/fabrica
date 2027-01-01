import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const origem = join(import.meta.dirname, "skills", "fabrica");
const casa = process.argv[2] ?? homedir();
const destinos = {
  claude: join(casa, ".claude", "skills", "fabrica"),
  codex: join(casa, ".agents", "skills", "fabrica"),
  gemini: join(casa, ".gemini", "config", "skills", "fabrica"),
};

for (const [ia, destino] of Object.entries(destinos)) {
  const skill = join(destino, "SKILL.md");
  if (existsSync(destino) && !(existsSync(skill) && /^name: fabrica\r?$/m.test(readFileSync(skill, "utf8")))) {
    throw new Error(`${destino} já existe e não é esta skill. Nada foi alterado ali.`);
  }
  cpSync(origem, destino, { recursive: true });
  // Só o usuário chama a fábrica. O Codex lê isso de agents/openai.yaml; no Antigravity resta a descrição.
  if (ia === "claude") {
    writeFileSync(skill, readFileSync(skill, "utf8").replace(/^(description: .*)$/m, "$1\ndisable-model-invocation: true"));
  }
  console.log(`${ia}: ${destino}`);
}
