# Files on macOS (zsh or bash; BSD tools)

Context: you have only the shell, on macOS. Use these commands for the five file operations.

macOS ships BSD `sed`, `find`, `grep` and `stat`, not the GNU ones. Three differences matter: `sed -i` needs an empty suffix argument, there is no `grep -P` or `readlink -f`, and `sed` has no `\n` in the replacement.

| To do | Command |
|---|---|
| list | `ls -la dir` · tree: `find . -maxdepth 3 -not -path './node_modules/*' -not -path './.git/*'` |
| read | `cat -n file` · size first: `wc -l file` · lines 40 to 80: `sed -n '40,80p' file` · `head -n 50`, `tail -n 30` |
| search | `grep -rn "text" dir` (`-I` skips binaries) · names: `find . -name '*.ts'` |
| write | `mkdir -p dir`, then `cat > path <<'EOF'` ... `EOF` (quoted: `$` and backticks stay) · append with `>>` |
| edit | the exact-once replace below · one line: `sed -i '' 's/old/new/' file` (the `''` is required) |
| move, delete | `mv a b` · `cp -R a b` (capital `-R`) · `rm file` |

Paths: a file name can differ only by case on the default volume, and `~/Library/...` holds app data. Quote paths with spaces. Do not touch `.DS_Store`.

## Exact-once replace

```
cat > .old.txt <<'EOF'
old lines
EOF
cat > .new.txt <<'EOF'
new lines
EOF
node -e 'const fs=require("fs");const [f,o,n]=process.argv.slice(1);const s=fs.readFileSync(f,"utf8");const a=fs.readFileSync(o,"utf8").replace(/\n$/,"");const c=s.split(a).length-1;if(c!==1){console.error("matches: "+c);process.exit(1)}fs.writeFileSync(f,s.replace(a,()=>fs.readFileSync(n,"utf8").replace(/\n$/,"")))' path .old.txt .new.txt; rm .old.txt .new.txt
```

`bun -e` takes the same script. macOS has no `node` unless installed: if neither exists, rewrite the whole file with the heredoc.
