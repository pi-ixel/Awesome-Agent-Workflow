param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir 'template-navigation.pptx'

function Add-NavigationButton($shapes, $name, $color, $x, $y, $click, $hover = 0) {
    $shape = $shapes.AddShape(1, $x, $y, 210, 95)
    $shape.Name = $name
    $shape.Fill.ForeColor.RGB = $color
    $shape.TextFrame.TextRange.Text = $name
    if ($click) { $shape.ActionSettings.Item(1).Action = $click }
    if ($hover) { $shape.ActionSettings.Item(2).Action = $hover }
}

$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    for ($i = 1; $i -le 4; $i++) {
        $slide = $deck.Slides.Add($i, 12)
        $slide.Name = "Page-$i"
        $slide.SlideShowTransition.AdvanceOnClick = 0
        $slide.SlideShowTransition.AdvanceOnTime = 0
        $text = $slide.Shapes.AddTextbox(1, 360, 25, 240, 80)
        $text.TextFrame.TextRange.Text = "PAGE $i"
    }
    $master = $deck.SlideMaster
    $layout = $deck.Slides.Item(1).CustomLayout
    $layout.Name = 'NativeActionLayout'
    Add-NavigationButton $master.Shapes 'Master Last' 12552224 40 180 4
    Add-NavigationButton $master.Shapes 'Master Overlap' 12552224 370 385 4
    Add-NavigationButton $master.Shapes 'Master Covered' 12552224 40 320 3
    Add-NavigationButton $layout.Shapes 'Layout First' 4203008 700 180 3 1
    Add-NavigationButton $layout.Shapes 'Layout Overlap' 4203008 370 385 3
    Add-NavigationButton $deck.Slides.Item(4).Shapes 'Sheet Cover' 255 40 320 0
    $deck.Slides.Item(2).DisplayMasterShapes = 0
    $onlyLayout = $master.CustomLayouts.Add($master.CustomLayouts.Count + 1)
    $onlyLayout.Name = 'WithoutMaster'
    $onlyLayout.DisplayMasterShapes = 0
    Add-NavigationButton $onlyLayout.Shapes 'Only Layout' 4203008 700 180 4
    $deck.Slides.Item(3).CustomLayout = $onlyLayout
    $deck.SaveAs($sample, 24)
} finally { $deck.Close() }

$deck = $app.Presentations.Open($sample, -1, 0, 0)
try {
    $layout = $deck.Slides.Item(1).CustomLayout
    if ($deck.SlideMaster.Shapes.Item('Master Last').ActionSettings.Item(1).Action -ne 4 -or
        $layout.Shapes.Item('Layout First').ActionSettings.Item(1).Action -ne 3 -or
        $layout.Shapes.Item('Layout First').ActionSettings.Item(2).Action -ne 1) {
        throw 'PowerPoint 重开后无法读取母版或版式放映动作'
    }
} finally { $deck.Close() }
Write-Output $sample
