import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const origem = join(import.meta.dirname, "skills", "fabrica");
const casa = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? homedir();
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

// Na máquina que fica ligada, o painel e o vigia viram um serviço. Depois da primeira vez, atualizar a skill já o reinicia.
const unidade = join(casa, ".config", "systemd", "user", "fabrica.service");
if (process.argv.includes("--central") || existsSync(unidade)) {
  if (process.platform !== "linux") throw new Error("--central precisa de Linux com systemd.");
  mkdirSync(dirname(unidade), { recursive: true });
  // Um serviço não lê o perfil do terminal, e é aqui que costumam ficar o `t3` e o `gh`.
  const programas = [dirname(process.execPath), join(casa, ".t3", "bin"), join(casa, ".local", "bin"), "/usr/local/bin", "/usr/bin", "/bin"];
  writeFileSync(unidade, `[Unit]
Description=Fábrica: painel e vigia
After=t3code.service

[Service]
Environment="PATH=${programas.join(":")}"
ExecStart="${process.execPath}" "${join(destinos.codex, "painel.ts")}" servidor --sempre
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
`);
  for (const args of [["daemon-reload"], ["enable", "fabrica"], ["restart", "fabrica"]]) {
    if (spawnSync("systemctl", ["--user", ...args], { stdio: "inherit" }).status !== 0) throw new Error(`Falhou: systemctl --user ${args.join(" ")}`);
  }
  console.log("central: painel e vigia ligados (systemctl --user status fabrica)");
}
