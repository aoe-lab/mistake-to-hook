# Finding mistakes and writing the report

## What counts

A mistake goes into the report when either is true:

- the same problem occurs in at least two sessions;
- the user clearly corrected the agent at least once, even if the operation itself succeeded.

Decide by meaning. "Don't merge again without my approval" is a correction; "don't show the header on mobile" is a requirement. Merge entries that have the same cause, even when their error texts differ. Count from the operation ids; do not estimate.

A correction is often about an operation further back. If the text says that earlier operations are not shown, look them up with `m2h ops --run <run> --session <first characters>`, or with `--match-file <file>` for a word you wrote to a file in the `work` folder, and read the file it names. If it says that more are not shown, go on with `--from`. To see everything stored about an operation, such as the new text of an edit, run `m2h ops --run <run> --op <id>,<id>`. If a correction is about an operation, do not report it without that operation. Other corrections, for example of a misunderstood requirement, are reported with the user's message as evidence.

Entries marked `IGNORED`, and mistakes that mean the same as one in the `ignored` list, go only in the last section.

## Can a hook stop it?

A hook sees one operation before it runs: the command, or the files and the new text of an edit, plus the folder, the shell and the client. It can also ask whether files exist. It cannot see the conversation, judge intent, or read file contents. If the mistake cannot be recognised from that, list it and say why, without offering a hook.

Suggest "skip" when the command fails by itself, a retry fixes it, and nothing else was harmed.

## Does it still happen?

For each mistake a hook can stop, write the fixed part of the command or edit, such as `pkill -f`, to a file in the `work` folder and run `m2h seen --run <run> --op <id>,<id>… --match-file <file>` with all its operation ids. If the user corrected operations that had succeeded, add `--corrected`: otherwise, when some of the operations failed, those that succeeded count as harmless. It shows, by client, the last day and client version with the mistake, and how many similar operations ran on newer versions without it.

If `maybeFixed` is true, an update of the client may already have fixed it. Look for it in the client's official release notes if you can go online. Search for general words only, never for text from a session. Then say in the report: the version it was last seen on, the version in use now, and the release note with its link, or that you found none. Recommend "skip", unless a hook still prevents some other harm, and name that harm.

`null` means that it cannot be told, for example because the client does not record its version. The mistake may also have stopped because of a new rule or different work, so never state that it is fixed without a release note.

## The report

Save it as Markdown in the `reports` folder, named by date and run, and show it in the conversation. For each mistake:

- what goes wrong, in one sentence;
- times and sessions, when it last happened and on which client version;
- one or two masked examples: the command, or what the user said;
- whether a hook can stop it;
- what happens if nothing is done;
- your recommendation.

Then add:

- clients that could not be read, with reasons, and for every client the operations without a result (`withoutResult`) and sessions without a known project (`withoutProject`), if there are any;
- user messages in total, how many you were given, and that the rest may hold corrections nobody has looked at;
- ignored mistakes, one line each, and that they can be restored.

Keep the operation ids and error keys of each mistake. The next steps need them.
