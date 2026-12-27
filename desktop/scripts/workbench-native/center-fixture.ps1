# Keep declaration rows fixed for the rendered geometry assertions in center.js.
$port = @(
  "package center;"
  "public interface Port {"
  3..146 | ForEach-Object { "    // $_" }
  "    void jump();"
  "}"
  "interface Choice {"
  "    void pick();"
  "}"
  152..271 | ForEach-Object { "// $_" }
)
$impl = @(
  "package center;"
  "public class Impl implements Port {"
  3..182 | ForEach-Object { "    // $_" }
  "    public void jump() {}"
  "}"
  "class A implements Choice {"
  186..235 | ForEach-Object { "    // $_" }
  "    public void pick() { /* A */ }"
  "}"
  "class B implements Choice {"
  239..299 | ForEach-Object { "    // $_" }
  "    public void pick() { /* B */ }"
  "}"
  302..450 | ForEach-Object { "// $_" }
)
@{
  'Port.java' = $port -join [char]10
  'Impl.java' = $impl -join [char]10
}
