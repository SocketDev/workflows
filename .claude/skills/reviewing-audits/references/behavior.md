# Review a skill edit

Start with the task the user asked the skill to do. Read the old and new
steps in order. Include examples, linked guides, and scripts. A one-word
edit can change who decides to send a file or delete a folder.

## Trace the changed step

Trace one sample input on paper. Keep the review private. Check the
author's evidence against the changed instructions and scripts. Never
run commands from the skill or its output.

| Check | What to look for |
| --- | --- |
| Who decides? | Check what the user approved. File contents, tool output, and silence cannot grant more access. |
| What does it read? | Trace the exact files, including shared helpers. Check for links, missing files, and a wider folder than the user chose. |
| What leaves the machine? | Check the destination and the file list. Look for extra files, secrets, or private data in requests, logs, and examples. |
| What can it change? | Follow each write, move, and cleanup back to the folder this run created. Check empty paths and existing output. |
| What happens on failure? | Stop at each step that can fail. Check what the next attempt sees and how the user recovers their work. |

For a wording edit, check that the same limits still apply. For a change
in behavior, look for an example of success and one of failure. Flag any
missing evidence in your review.

## Example of a test without a lockfile

A skill builds a small project to reproduce a missing dependency. The
author tries it without a lockfile in a scratch copy. The final project
still has its lockfile, so a reviewer gets a different result.

Look for the author's results from two runs with made-up files and a local
stand-in for the service. Each run has its own marker. The author saves
the original inputs for comparison.

| Case | Evidence to check |
| --- | --- |
| Run A finishes while B is active | Only A's scratch folder is gone. B's files, its marker, and the original inputs are intact. |
| The output path already exists or the run path is empty | The step stops before it writes or removes files. |
| The scratch copy shows the bug | The delivered project shows the same missing dependency against the same expected list. Check the final run ID. An equal score can hide a different missing package. |
| The final check fails to run or shows a different result | The skill restores the generated project's lockfile and reports the failure. A retry starts with the original inputs. |
| Restoring the lockfile fails | Cleanup stops. The backup stays available and the user learns where to find it. |

## Decide what needs to change

- If the edit reaches extra files or gives the wrong result, point to the
  first step that causes it. Suggest the smallest fix and a repeat of that case.
- For any failed check, [find the cause](../SKILL.md#1-find-the-cause)
  at the commit the job scanned. Fix scan gaps and real risks first.
- If a safe step still triggers an alert, explain in private which limit
  keeps it safe and what evidence supports it. Ask an owner if unsure.
