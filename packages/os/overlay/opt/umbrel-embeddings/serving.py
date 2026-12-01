"""How umbrelOS's model servers listen: HTTP over the unix socket systemd holds
for the service and starts it for (see the umbrel-embeddings units).

  POST <path>  the bytes to read -> what the model made of them, as JSON
"""

import json
import os
import re
import select
import socket
from http.server import BaseHTTPRequestHandler
from socketserver import UnixStreamServer


class Rejected(Exception):
	"""What was sent is not something the model can read"""


# Intel's low-power chips (an Umbrel Home's and an Umbrel Pro's among them),
# which run at their power limit whatever they are given to do
AT_THEIR_POWER_LIMIT = re.compile(r'\b(N5105|N100|N150|N300)\b')


def background_threads():
	"""How many threads a model that reads in the background runs on.

	A quarter of the cores, as umbreld's background work has, on most devices:
	given more, the models read slower on a CPU with performance and efficiency
	cores, gained nothing past about eight, and ran a Raspberry Pi's fan harder.
	The chips in AT_THEIR_POWER_LIMIT are given all of them. They use the same
	power however many cores are busy, so more threads only finish the same work
	sooner: indexing measured 1.4 to 1.7 times faster on them, on a quarter less
	energy, and no hotter."""
	cores = len(os.sched_getaffinity(0))
	try:
		with open('/proc/cpuinfo') as cpuinfo:
			model = next((line for line in cpuinfo if line.startswith('model name')), '')
	except OSError:
		model = ''
	return cores if AT_THEIR_POWER_LIMIT.search(model) else max(1, cores // 4)


def serve(routes, idle_seconds=None):
	"""Answers each path in `routes` with what its function returns for the
	request's body, and returns once nothing has been asked for `idle_seconds`"""

	class Handler(BaseHTTPRequestHandler):
		def do_POST(self):
			body = self.rfile.read(int(self.headers.get('Content-Length', 0)))
			route = routes.get(self.path)
			if not route:
				return self.respond(404, {'error': 'not found'})
			try:
				self.respond(200, route(body))
			except Rejected as error:
				self.respond(400, {'error': str(error)})
			except Exception as error:
				self.respond(500, {'error': str(error)[:200]})

		def respond(self, status, payload):
			body = json.dumps(payload).encode()
			self.send_response(status)
			self.send_header('Content-Type', 'application/json')
			self.send_header('Content-Length', str(len(body)))
			self.end_headers()
			self.wfile.write(body)

		def log_message(self, *args):
			pass

	with UnixStreamServer(None, Handler, bind_and_activate=False) as server:
		# The listening socket systemd holds for this service
		server.socket.close()
		server.socket = socket.socket(fileno=3)
		# Exiting is safe at any moment: a request that arrives as this does stays
		# on the socket, and systemd starts the server again for it
		while select.select([server], [], [], idle_seconds)[0]:
			server.handle_request()
