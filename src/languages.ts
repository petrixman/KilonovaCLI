import path from "node:path";

export interface KnownLanguage {
  internalName: string;
  printableName: string;
  defaultFilename: string;
  extensions: string[];
  aliases: string[];
}

export const KNOWN_LANGUAGES: readonly KnownLanguage[] = [
  {
    internalName: "cpp20",
    printableName: "C++20",
    defaultFilename: "main.cpp",
    extensions: [".cpp", ".cc", ".cxx", ".c++", ".cpp20"],
    aliases: ["cpp", "c++", "c++20", "g++", "g++20"],
  },
  {
    internalName: "cpp23",
    printableName: "C++23",
    defaultFilename: "main.cpp",
    extensions: [".cpp23"],
    aliases: ["c++23", "g++23"],
  },
  {
    internalName: "cpp17",
    printableName: "C++17",
    defaultFilename: "main.cpp",
    extensions: [".cpp17"],
    aliases: ["c++17", "g++17"],
  },
  {
    internalName: "cpp14",
    printableName: "C++14",
    defaultFilename: "main.cpp",
    extensions: [".cpp14"],
    aliases: ["c++14", "g++14"],
  },
  {
    internalName: "cpp11",
    printableName: "C++11",
    defaultFilename: "main.cpp",
    extensions: [".cpp11"],
    aliases: ["c++11", "g++11"],
  },
  {
    internalName: "c",
    printableName: "C",
    defaultFilename: "main.c",
    extensions: [".c"],
    aliases: ["gcc"],
  },
  {
    internalName: "python3",
    printableName: "Python 3",
    defaultFilename: "main.py",
    extensions: [".py", ".py3"],
    aliases: ["py", "py3", "python"],
  },
  {
    internalName: "rust",
    printableName: "Rust",
    defaultFilename: "main.rs",
    extensions: [".rs"],
    aliases: ["rs"],
  },
  {
    internalName: "java",
    printableName: "Java",
    defaultFilename: "Main.java",
    extensions: [".java"],
    aliases: [],
  },
  {
    internalName: "kotlin",
    printableName: "Kotlin",
    defaultFilename: "main.kt",
    extensions: [".kt"],
    aliases: ["kt"],
  },
  {
    internalName: "golang",
    printableName: "Go",
    defaultFilename: "main.go",
    extensions: [".go"],
    aliases: ["go"],
  },
  {
    internalName: "nodejs",
    printableName: "Node.js",
    defaultFilename: "index.js",
    extensions: [".js", ".mjs"],
    aliases: ["js", "node", "javascript"],
  },
  {
    internalName: "pascal",
    printableName: "Pascal",
    defaultFilename: "main.pas",
    extensions: [".pas"],
    aliases: ["pas", "fpc"],
  },
  {
    internalName: "php",
    printableName: "PHP",
    defaultFilename: "index.php",
    extensions: [".php"],
    aliases: [],
  },
  {
    internalName: "julia",
    printableName: "Julia",
    defaultFilename: "main.jl",
    extensions: [".jl"],
    aliases: ["jl"],
  },
  {
    internalName: "lean",
    printableName: "Lean 4",
    defaultFilename: "main.lean",
    extensions: [".lean"],
    aliases: ["lean4"],
  },
  {
    internalName: "nasm",
    printableName: "NASM (x86-64)",
    defaultFilename: "main.asm",
    extensions: [".asm"],
    aliases: ["asm"],
  },
  {
    internalName: "outputOnly",
    printableName: "Output Only",
    defaultFilename: "output.txt",
    extensions: [".output_only"],
    aliases: ["outputonly", "output_only", "output-only"],
  },
  {
    internalName: "ai",
    printableName: "AI",
    defaultFilename: "submit.csv",
    extensions: [".ai", ".csv"],
    aliases: [],
  },
];

/**
 * Normalizes a user-supplied language name or alias into Kilonova's internal language name.
 * If unknown, returns the trimmed input unchanged so new server-side languages still work.
 */
export function normalizeLanguage(input: string): string {
  const trimmed = input.trim();
  const lower = trimmed.toLowerCase();

  for (const lang of KNOWN_LANGUAGES) {
    if (lang.internalName.toLowerCase() === lower) {
      return lang.internalName;
    }
    if (lang.printableName.toLowerCase() === lower) {
      return lang.internalName;
    }
    if (lang.aliases.includes(lower)) {
      return lang.internalName;
    }
  }
  return trimmed;
}

/**
 * Infers a Kilonova internal language name from a source file path.
 */
export function detectLanguageFromFilename(filePath: string): string | undefined {
  const ext = path.extname(filePath).toLowerCase();
  if (!ext) return undefined;

  for (const lang of KNOWN_LANGUAGES) {
    if (lang.extensions.includes(ext)) {
      return lang.internalName;
    }
  }
  return undefined;
}

/**
 * Picks a sensible default filename for a given Kilonova internal language name.
 */
export function defaultFilenameForLanguage(language: string): string {
  const normalized = normalizeLanguage(language);
  const found = KNOWN_LANGUAGES.find((l) => l.internalName === normalized);
  return found?.defaultFilename ?? "main.txt";
}
