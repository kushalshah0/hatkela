# Used by the other scripts: downloads what builds Android code, once.
tools=${XDG_CACHE_HOME:-$HOME/.cache}/palmdeck-build
mkdir -p "$tools"
get() { [ -s "$tools/$1" ] || { curl -fsSL -o "$tools/$1.part" "$2" && mv "$tools/$1.part" "$tools/$1"; }; }
get ecj.jar https://repo1.maven.org/maven2/org/eclipse/jdt/ecj/3.38.0/ecj-3.38.0.jar
get platform.zip https://dl.google.com/android/repository/platform-35_r02.zip
get bt.zip https://dl.google.com/android/repository/build-tools_r35_linux.zip
get jre.tgz https://api.adoptium.net/v3/binary/latest/21/ga/linux/x64/jre/hotspot/normal/eclipse
[ -d "$tools/jre" ] || { mkdir "$tools/jre"; tar -xzf "$tools/jre.tgz" -C "$tools/jre" --strip-components=1; }
[ -e "$tools/android.jar" ] || unzip -qoj "$tools/platform.zip" '*/android.jar' -d "$tools"
[ -d "$tools/bt" ] || { unzip -qo "$tools/bt.zip" -d "$tools/bt.part"; mv "$tools/bt.part/"* "$tools/bt"; rmdir "$tools/bt.part"; }
bt=$tools/bt java=$tools/jre/bin/java
