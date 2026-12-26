# $local holds agy's own settings. Output: {settings, rules}, where rules are the
# permission rules of this run, which the next run passes back as $previous.
def lists: ["allow", "ask", "deny"];

# Claude's trailing " *" matches any arguments, and an agy rule is a prefix already.
def claude_ask:
  [ .permissions.ask[]? | select(startswith("Bash("))
    | sub("^Bash\\("; "") | sub("( \\*|:\\*)?\\)$"; "")
    | if test("\\*") then error("no agy form for this ask rule of claude/settings.json: \(.)") else "command(\(.))" end ];

# Rules hold absolute paths only. Without a notebook its rules would name "/topics".
def expand($home; $notebook; $dotfiles):
  map(select($notebook != "" or (contains("$AI_NOTEBOOK_PATH") | not))
    | select($dotfiles != "" or (contains("$DOTFILES_HOME") | not))
    | sub("\\(~/"; "(" + $home + "/")
    | split("$AI_NOTEBOOK_PATH") | join($notebook)
    | split("$DOTFILES_HOME") | join($dotfiles));

def merge($local; $managed; $claude; $previous; $home; $notebook; $dotfiles):
  ($managed.permissions
    | .ask += ($claude | claude_ask)
    | map_values(expand($home; $notebook; $dotfiles))) as $rules
  | $local * $managed
  | .permissions = ($local.permissions // {})
  | reduce lists[] as $list (.;
      .permissions[$list] = ((.permissions[$list] // []) - ($previous[$list] // []) - $rules[$list]) + $rules[$list])
  | {settings: ., rules: $rules};

if ($local | length) > 1 then error("the agy settings hold more than one JSON document") else . end
| merge($local[0] // {}; $managed[0]; $claude[0]; $previous[0] // {}; $home; $notebook; $dotfiles)
