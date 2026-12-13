import fs from 'fs';
import path from 'path';

/**
 * Enforces Blueprint §17.4 & Task 10:
 * Production code under src/ must NEVER import from test, fixture, or mock directories.
 */
describe('Production Import Protection Lint Check', () => {
  const findFiles = (dir: string, extensions: string[]): string[] => {
    let results: string[] = [];
    if (!fs.existsSync(dir)) return results;
    const list = fs.readdirSync(dir);
    for (const file of list) {
      const fullPath = path.join(dir, file);
      const stat = fs.statSync(fullPath);
      if (stat.isDirectory()) {
        if (file !== 'node_modules' && file !== 'dist' && file !== '.git') {
          results = results.concat(findFiles(fullPath, extensions));
        }
      } else {
        if (extensions.some((ext) => file.endsWith(ext))) {
          results.push(fullPath);
        }
      }
    }
    return results;
  };

  it('Verifies that no backend production file in src/ imports from tests, fixtures, or mocks', () => {
    const backendSrcDir = path.resolve(process.cwd(), 'src');
    const sourceFiles = findFiles(backendSrcDir, ['.ts', '.js']);

    const violations: { file: string; line: number; importStatement: string }[] = [];
    const forbiddenPattern = /(from\s+['"][^'"]*(tests|fixtures|mocks)[^'"]*['"]|import\s*\(['"][^'"]*(tests|fixtures|mocks)[^'"]*['"]\))/i;

    for (const filePath of sourceFiles) {
      const content = fs.readFileSync(filePath, 'utf-8');
      const lines = content.split('\n');

      lines.forEach((lineText, idx) => {
        // Strip comment lines
        const trimmed = lineText.trim();
        if (trimmed.startsWith('//') || trimmed.startsWith('*')) return;

        if (forbiddenPattern.test(lineText)) {
          violations.push({
            file: path.relative(backendSrcDir, filePath),
            line: idx + 1,
            importStatement: lineText.trim(),
          });
        }
      });
    }

    if (violations.length > 0) {
      console.error('Production import rule violations found:', violations);
    }

    expect(violations).toEqual([]);
  });

  it('Verifies that no frontend production file in src/ imports from tests, fixtures, or mocks', () => {
    const frontendSrcDir = path.resolve(process.cwd(), '../weather-IQ-frontend/src');
    const sourceFiles = findFiles(frontendSrcDir, ['.ts', '.tsx', '.js', '.jsx']);

    const violations: { file: string; line: number; importStatement: string }[] = [];
    const forbiddenPattern = /(from\s+['"][^'"]*(tests|fixtures|mocks)[^'"]*['"]|import\s*\(['"][^'"]*(tests|fixtures|mocks)[^'"]*['"]\))/i;

    for (const filePath of sourceFiles) {
      const content = fs.readFileSync(filePath, 'utf-8');
      const lines = content.split('\n');

      lines.forEach((lineText, idx) => {
        const trimmed = lineText.trim();
        if (trimmed.startsWith('//') || trimmed.startsWith('*')) return;

        if (forbiddenPattern.test(lineText)) {
          violations.push({
            file: path.relative(frontendSrcDir, filePath),
            line: idx + 1,
            importStatement: lineText.trim(),
          });
        }
      });
    }

    if (violations.length > 0) {
      console.error('Frontend production import rule violations found:', violations);
    }

    expect(violations).toEqual([]);
  });
});
