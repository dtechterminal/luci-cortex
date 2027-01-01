{%
	include("./root/usr/share/firewall4/main.uc", { getenv: (v) => v == 'ACTION' ? 'print' : null })
%}
