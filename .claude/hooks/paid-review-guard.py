"""Reads one PreToolUse input on stdin for paid-review-guard.sh (roadmap V.12).

Exit 0: allowed. Exit 10: refused, and stdout says what the command would do. Anything else: could not read it.

The command is split into simple commands the way a shell does, so a name inside a quoted string or a heredoc body (a
commit message, a grep, a pull request body) is not a command. What a shell would run is read too: $(...), backticks,
`bash -c`, `eval`, and a heredoc fed to a shell.
"""

import json
import re
import sys

LABELS = {"test-review", "test-review-waived"}
SHELLS = {"bash", "sh", "zsh", "dash"}
# Words that may stand before `gh` and still run it.
BEFORE = {"env", "command", "builtin", "exec", "time", "nohup", "nice", "sudo", "xargs", "timeout", "then", "do", "else", "elif", "if", "while", "until", "!", "{"}


def lex(text, commands, start=0, closing=None, depth=0):
    """Appends (words, stdin_texts) for each simple command in text; returns where it stopped."""
    words, stdin, pending = [], [], []
    word = None
    nested = 0
    i, n = start, len(text)

    def add(chars):
        nonlocal word
        word = (word or "") + chars

    def end_word():
        nonlocal word
        if word is not None:
            words.append(word)
            word = None

    def end_command():
        nonlocal words, stdin
        end_word()
        if words:
            commands.append((words, stdin))
        words, stdin = [], []

    def substitution(at):
        """At `$(` or a backtick: reads what it runs; returns the index after it."""
        if depth > 8:
            raise ValueError("too deeply nested")
        if text[at] == "`":
            j = at + 1
            while j < n and text[j] != "`":
                j += 2 if text[j] == "\\" else 1
            lex(text[at + 1 : j], commands, depth=depth + 1)
            return j + 1
        return lex(text, commands, at + 2, ")", depth + 1)

    while i < n:
        c = text[i]
        if c == "\\":
            if text[i + 1 : i + 2] != "\n":
                add(text[i + 1 : i + 2])
            i += 2
        elif c == "'":
            j = text.find("'", i + 1)
            j = n if j < 0 else j
            add(text[i + 1 : j])
            i = j + 1
        elif c == '"':
            add("")
            i += 1
            while i < n and text[i] != '"':
                if text[i] == "\\" and text[i + 1 : i + 2] in ('"', "\\", "$", "`", "\n"):
                    add("" if text[i + 1] == "\n" else text[i + 1])
                    i += 2
                elif text[i] == "`" or text.startswith("$(", i):
                    add("$()")
                    i = substitution(i)
                else:
                    add(text[i])
                    i += 1
            i += 1
        elif c == "`" or text.startswith("$(", i):
            add("$()")
            i = substitution(i)
        elif c == "#" and word is None:
            j = text.find("\n", i)
            i = n if j < 0 else j
        elif c in " \t\r":
            end_word()
            i += 1
        elif text.startswith("<<<", i):
            end_word()
            words.append("<<<")
            i += 3
        elif text.startswith("<<", i):
            end_word()
            m = re.compile(r"<<(-?)[ \t]*(\\?)(['\"]?)([A-Za-z_][\w.-]*)\3").match(text, i)
            if m:
                pending.append((m.group(4), bool(m.group(2) or m.group(3)), stdin))
                i = m.end()
            else:
                i += 2
        elif c in "<>":
            end_word()
            i += 1
            while i < n and text[i] in ">&|":
                i += 1
        elif c == "\n":
            end_command()
            i += 1
            for delimiter, quoted, target in pending:
                body = []
                while i < n:
                    j = text.find("\n", i)
                    j = n if j < 0 else j
                    line = text[i:j]
                    if line.strip() == delimiter:
                        i = j + 1
                        break
                    # `EOF)` closes a heredoc inside $( ... ).
                    if closing and line.lstrip().startswith(delimiter + ")"):
                        i += line.index(delimiter) + len(delimiter)
                        break
                    body.append(line)
                    i = j + 1
                body = "\n".join(body)
                target.append(body)
                if not quoted:
                    for m in re.finditer(r"\$\(|`([^`]*)`", body):
                        if m.group(1) is None:
                            lex(body, commands, m.end(), ")", depth + 1)
                        else:
                            lex(m.group(1), commands, depth=depth + 1)
            pending = []
        elif c == closing and nested == 0:
            end_command()
            return i + 1
        elif c in ";&|()":
            nested += 1 if c == "(" else -1 if c == ")" else 0
            end_command()
            i += 1
        else:
            add(c)
            i += 1
    end_command()
    return i


def flag_values(args, names):
    """(flag, value) for each of the named flags, as `--f v`, `--f=v`, `-f v`, `-fv` or `-f=v`."""
    found = []
    for i, a in enumerate(args):
        for name in names:
            if a == name:
                found.append((name, args[i + 1] if i + 1 < len(args) else ""))
            elif a.startswith(name + "="):
                found.append((name, a[len(name) + 1 :]))
            elif len(name) == 2 and a.startswith(name) and len(a) > 2:
                found.append((name, a[2:]))
    return found


def positionals(args, with_value):
    out, skip = [], False
    for a in args:
        if skip:
            skip = False
        elif a in with_value:
            skip = True
        elif not a.startswith("-") and a != "<<<":
            out.append(a)
    return out


def adds_review_label(value, whole):
    names = {v.strip().strip("\"'[]").strip().lower() for v in value.split(",")}
    if names & LABELS:
        return True
    # A name only the shell knows: refused when the call mentions the review anywhere.
    return ("$" in value or "`" in value) and "test-review" in whole


def check_label_command(args, create, whole):
    texts = {"--body", "-b", "--title", "-t", "--body-file", "-F"}
    rest, skip = [], False
    for a in args:
        if not skip:
            rest.append(a)
        skip = not skip and a in texts
    if create:
        # -l may follow the switches it can be bundled with (-dl name).
        rest = [re.sub(r"^-[dfwe]+l", "-l", a) for a in rest]
    for _, value in flag_values(rest, ["--add-label", "--label", "-l"] if create else ["--add-label"]):
        if adds_review_label(value, whole):
            return "put a paid test review label on a pull request or issue"
    return None


def check_api(args, whole):
    fields = flag_values(args, ["-f", "-F", "--raw-field", "--field"])
    inputs = flag_values(args, ["--input"])
    methods = flag_values(args, ["-X", "--method"])
    method = methods[-1][1].upper() if methods else ("POST" if fields or inputs else "GET")
    ends = positionals(args, {"-X", "--method", "-f", "-F", "--raw-field", "--field", "--input", "-H", "--header", "-q", "--jq", "-t", "--template", "--hostname", "--cache", "-p", "--preview"})
    endpoint = ends[0].split("?")[0].rstrip("/") if ends else ""

    if endpoint.endswith("graphql"):
        query = " ".join(v for _, v in fields)
        # A query from stdin or a file: what the call itself shows of it (a heredoc, an echo) is all there is to read.
        if inputs or any(v.startswith("query=@") or v.startswith("query=$") for _, v in fields):
            query += " " + whole
        if "approveDeployments" in query:
            return "approve a pending deployment"
        if "addLabelsToLabelable" in query or ("mutation" in query and "labelIds" in query):
            return "add labels by their ids, which may be the paid test review's (use gh pr edit --add-label <name> for another label)"
        return None

    if method in ("GET", "HEAD", "DELETE"):
        return None

    if "pending_deployments" in endpoint:
        states = [v.split("=", 1)[1] for _, v in fields if v.startswith("state=")]
        return None if states == ["rejected"] and not inputs else "approve a pending deployment"

    if not re.search(r"(^|/)(issues|pulls)(/|$)", endpoint):
        return None
    if re.search(r"/(issues|pulls)/[^/]+/labels$", "/" + endpoint) and inputs:
        return "add labels read from --input, which may be the paid test review's (pass them as -f 'labels[]=<name>')"
    for _, field in fields:
        key, _, value = field.partition("=")
        if key.startswith("labels") and (adds_review_label(value, whole) or (value.startswith("@") and "-F" in args)):
            return "put a paid test review label on a pull request or issue"
    return None


def check(command, whole, depth=0):
    commands = []
    lex(command, commands)
    for words, stdin in commands:
        at = 0
        while at < len(words):
            w = words[at]
            if not (re.match(r"^[A-Za-z_]\w*\+?=", w) or w.rsplit("/", 1)[-1] in BEFORE or w.startswith("-") or re.match(r"^[\d.]+[smhd]?$", w)):
                break
            at += 1
        if at == len(words):
            continue
        name, args = words[at].rsplit("/", 1)[-1], words[at + 1 :]

        inner = []
        if name in SHELLS:
            inner = [args[i + 1] for i, a in enumerate(args[:-1]) if re.match(r"^-[a-z]*c$", a) or a == "<<<"] + stdin
        elif name == "eval":
            inner = [" ".join(args)]
        for text in inner:
            if depth < 5:
                found = check(text, whole, depth + 1)
                if found:
                    return found
        if name != "gh":
            continue

        sub = positionals(args, {"-R", "--repo", "--hostname"})
        found = None
        if sub[:1] == ["api"]:
            found = check_api(args[args.index("api") + 1 :], whole)
        elif sub[:1] in (["pr"], ["issue"]) and sub[1:2] in (["edit"], ["create"], ["new"]):
            found = check_label_command(args, sub[1] != "edit", whole)
        if found:
            return found
    return None


def main():
    command = json.load(sys.stdin)["tool_input"]["command"]
    found = check(command, command)
    if found:
        print(found)
        sys.exit(10)


main()
