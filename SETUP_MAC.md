# Setup on macOS

## 1. Install Node.js

If you use Homebrew:

```bash
brew install node
```

## 2. Install dependencies

```bash
cd ai-manager-mvp
npm install
npm run build
```

## 3. Make sure agent CLIs work

```bash
claude --version
codex --version
```

Run each once and login if needed:

```bash
claude
codex
```

## 4. Add your project

Edit:

```bash
config/projects.yaml
```

Example:

```yaml
projects:
  hot-deal:
    repoPath: /Users/do/projects/hot_deal
    mainBranch: main
    testCommand: ./gradlew test
    buildCommand: ./gradlew build
    protectedFiles:
      - .env
      - .env.*
      - "**/application-prod.yml"
      - "**/secrets/**"
```

## 5. Validate

```bash
npm run dev -- doctor hot-deal
```

## 6. Run

```bash
npm run dev -- run hot-deal "Implement housekeeping data cleanup for MySQL and MongoDB"
```
