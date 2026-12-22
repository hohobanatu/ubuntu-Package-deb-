# hello-native

A minimal native Ubuntu package used by the integration tests and the README walkthrough.

Build it with `dpkg-buildpackage -us -uc -b` from this directory. The package installs `hello.sh` as `/usr/bin/hello.sh`.
