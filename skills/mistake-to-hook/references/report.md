# Finding mistakes and writing the report

## What counts

A mistake goes into the report when either is true:

- the same problem occurs in at least two sessions;
- the user clearly corrected the agent at least once, even if the operation itself succeeded.

Decide by meaning. "Don't merge again without my approval" is a correction; "don't show the header on mobile" is a requirement. Merge entries that have the same cause, even when their error texts differ. Count from the operation ids; do not estimate.

A correction is often about an operation further back. If the text says that earlier operations are not shown, look them up with `m2h ops --run <run> --match "<word>"`, or `--session <first characters>`, and read the file it names. Do not report a correction without the operation it is about.

Entries marked `IGNORED`, and mistakes that mean the same as one in the `ignored` list, go only in the last section.

## Can a hook stop it?

A hook sees one operation before it runs: the command, or the files and the new text of an edit, plus the folder, the shell and the client. It can also ask whether files exist. It cannot see the conversation, judge intent, or read file contents. If the mistake cannot be recognised from that, list it and say why, without offering a hook.

Suggest "skip" when the command fails by itself, a retry fixes it, and nothing else was harmed.

## The report

Save it as Markdown in the `reports` folder, named by date and run, and show it in the conversation. For each mistake:

- what goes wrong, in one sentence;
- times and sessions;
- one or two masked examples: the command, or what the user said;
- whether a hook can stop it;
- what happens if nothing is done;
- your recommendation.

Then add:

- clients that could not be read, with reasons;
- user messages in total, how many you were given, and that the rest may hold corrections nobody has looked at;
- ignored mistakes, one line each, and that they can be restored.

Keep the operation ids and error keys of each mistake. The next steps need them.
