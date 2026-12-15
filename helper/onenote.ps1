# Pluset's bridge to the OneNote desktop app, through its COM API (Windows only). Read-only: it lists
# the open notebooks and exports pages as PDF (OneNote draws the handwriting itself); it never
# changes a notebook. obsidian/onenoteBridge.ts (Obsidian) and helper/onenote.mjs (the helper, for the
# browser extension) run it with $Command, $Ids and $OutDir set in front; with $OutDir empty, the
# PDFs go in a new folder in Windows' temporary folder, which the answer names.
# Answers on stdout as one line of JSON: {"items": [...]}, {"files": [...], "dir"} or {"error", "message"}.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

function Answer($obj) { [Console]::Out.Write((ConvertTo-Json -InputObject $obj -Compress -Depth 4)) }

try {
  $one = New-Object -ComObject OneNote.Application
} catch {
  Answer @{ error = 'no_onenote'; message = $_.Exception.Message }
  exit 0
}

# Notebooks, section groups, sections and pages, in OneNote's order, each naming its parent. The
# recycle bin is left out.
function Walk($node, $parent, $items) {
  foreach ($c in $node.ChildNodes) {
    $kind = $null
    switch ($c.LocalName) {
      'Notebook' { $kind = 'notebook' }
      'SectionGroup' { $kind = 'group' }
      'Section' { $kind = 'section' }
      'Page' { $kind = 'page' }
    }
    if (-not $kind) { continue }
    if ($c.GetAttribute('isRecycleBin') -eq 'true' -or $c.GetAttribute('isInRecycleBin') -eq 'true') { continue }
    [void]$items.Add([ordered]@{
      kind = $kind
      id = $c.GetAttribute('ID')
      name = $c.GetAttribute('name')
      parent = $parent
      modified = $c.GetAttribute('lastModifiedTime')
      level = $c.GetAttribute('pageLevel')
      locked = ($c.GetAttribute('locked') -eq 'true')
    })
    if ($kind -ne 'page') { Walk $c $c.GetAttribute('ID') $items }
  }
}

try {
  if ($Command -eq 'list') {
    $xml = ''
    $one.GetHierarchy('', 4, [ref]$xml) # 4: down to pages
    $doc = New-Object System.Xml.XmlDocument
    $doc.LoadXml($xml)
    $items = New-Object System.Collections.ArrayList
    Walk $doc.DocumentElement $null $items
    Answer @{ items = @($items) }
  } elseif ($Command -eq 'export') {
    if (-not $OutDir) {
      $OutDir = Join-Path ([IO.Path]::GetTempPath()) ('pluset-onenote-' + [guid]::NewGuid().ToString())
      [void](New-Item -ItemType Directory -Path $OutDir)
      $MadeDir = $OutDir
    }
    $files = New-Object System.Collections.ArrayList
    foreach ($id in $Ids) {
      $out = Join-Path $OutDir ([guid]::NewGuid().ToString() + '.pdf')
      $one.Publish($id, $out, 3, '') # 3: PDF
      [void]$files.Add($out)
    }
    Answer @{ files = @($files); dir = $OutDir }
  } else {
    Answer @{ error = 'failed'; message = "Unknown command $Command" }
  }
} catch {
  # A folder it made is named, so it's removed even when the export failed.
  Answer @{ error = 'failed'; message = $_.Exception.Message; dir = $MadeDir }
}
