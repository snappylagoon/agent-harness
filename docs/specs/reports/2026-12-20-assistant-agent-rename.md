Status: Offline identity comparison passed, 2026-12-20.

# Assistant agent rename

The comparison parsed the shipped agent YAML before and after substituting the catalogue ID `assistant` for `agha`. It removed the identity field from each definition and compared the remaining parsed fields for exact equality. All fields matched, including the 174-byte instruction, the `agha` bootstrap skill, and write access. This comparison checks configuration equivalence across harnesses. It uses no model calls.
