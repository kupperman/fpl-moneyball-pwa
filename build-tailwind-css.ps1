$ErrorActionPreference = "Stop"
Set-Location -LiteralPath $PSScriptRoot

npx --yes tailwindcss@3.4.17 `
  --config ./tailwind.config.cjs `
  --input ./tailwind-source.css `
  --output ./tailwind.css `
  --minify

if ($LASTEXITCODE -ne 0) {
  throw "Tailwind CSS build failed with exit code $LASTEXITCODE"
}
