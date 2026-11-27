# Security

Please report a vulnerability privately through GitHub's
[private vulnerability reporting](https://github.com/datrax-eu/intrx/security/advisories/new),
not in a public issue. You will get an answer within a week.

IntrX sends what you give it to the model servers you configure, and runs the
tools you give it with the arguments the model chose. Check tool arguments in
the tool itself when a wrong value could do harm; the schema check is a help to
the model, not a security boundary.
