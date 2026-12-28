# Keep declaration rows fixed for the rendered geometry assertions in center.js.
param([switch]$SameFile)
if ($SameFile) {
  $same = @(
    "package center;"
    "public interface Same {"
    "    void middle();"
    "}"
    "class Here implements Same {"
    6..146 | ForEach-Object { "    // $_" }
    "    public void middle() {}"
    "}"
    "interface Edge {"
    "    void tail();"
    "}"
    "class Last implements Edge {"
    153..280 | ForEach-Object { "    // $_" }
    "    public void tail() {}"
    "}"
  )
  return @{
    'Same.java' = $same -join [char]10
    'TextBoundary.java' = "//" + ("界" * 682) + "abc`r`n//" + ("界" * 682) + "ab"
    'FixApi.java' = 'interface FixApi { void save(String value); }'
    'FixCaller.java' = "class FixCaller {`nFixApi api;`nvoid go(Long id){`napi.save(id);`n}`n}"
  }
}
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
  'Member.java' = "class Member {`n    Api api;`n    void call(Boolean id){`n        api.ru(id);`n    }`n}"
  'TypeUse.java' = "package demo;`r`nimport java.util.Map; // keep`r`nclass TypeUse { Arr names; }`r`n"
  'a/ArrayList.java' = 'package a; public class ArrayList {}'
  'b/ArrayList.java' = 'package b; public class ArrayList {}'
  'c/ArrayList.java' = 'package c; /* public */ class ArrayList {}'
  'Paging.java' = (1..260 | ForEach-Object { "// NativePageHit $_" }) -join [char]10
  'Api.java' = 'interface Api { void run(Boolean b); }'
  'Caller.java' = 'class Caller { Api api; void go(Integer id){ api.run(id); } }'
  'Peer.java' = 'class Peer { Api api; void go(Integer id){ api.run(id); } }'
  'Port.java' = $port -join [char]10
  'Impl.java' = $impl -join [char]10
}
