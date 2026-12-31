export const SMOKE: string[];
export const RULES: [RegExp, string[] | "itself" | "smoke" | "all"][];
export function isDoc(file: string): boolean;
export function affected(files: string[]): {
  docsOnly: boolean;
  units: "all" | "changed" | "none";
  specs: string[] | null;
};
