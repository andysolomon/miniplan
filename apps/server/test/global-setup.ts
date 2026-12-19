export default function setup() {
  if ((process.env.TEST_DATABASE_URL ?? "") === "") {
    console.warn(
      "\nTEST_DATABASE_URL is not set, so every Postgres-backed test is skipped. Run `pnpm check` from the repo root: it starts a throwaway Postgres and runs them all.\n"
    )
  }
}
