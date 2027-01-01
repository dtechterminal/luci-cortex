/* libubus for the test bench: types only, see recorder.c */
#pragma once
#include <libubox/blobmsg.h>
#define UBUS_STATUS_INVALID_ARGUMENT 2
#ifndef ARRAY_SIZE
#define ARRAY_SIZE(a) (sizeof(a) / sizeof((a)[0]))
#endif
struct ubus_context; struct ubus_object; struct ubus_request_data;
typedef int (*ubus_handler_t)(struct ubus_context *, struct ubus_object *, struct ubus_request_data *, const char *, struct blob_attr *);
struct ubus_method { const char *name; ubus_handler_t handler; const struct blobmsg_policy *policy; int n_policy; };
struct ubus_object_type { const char *name; const struct ubus_method *methods; int n_methods; };
struct ubus_object { const char *name; struct ubus_object_type *type; const struct ubus_method *methods; int n_methods;
	void (*subscribe_cb)(struct ubus_context *, struct ubus_object *); bool has_subscribers; };
int ubus_notify(struct ubus_context *c, struct ubus_object *o, const char *type, struct blob_attr *msg, int timeout);
#define UBUS_METHOD(n, h, p) { .name = n, .handler = h, .policy = p, .n_policy = ARRAY_SIZE(p) }
#define UBUS_METHOD_NOARG(n, h) { .name = n, .handler = h }
#define UBUS_OBJECT_TYPE(n, m) { .name = n, .methods = m, .n_methods = ARRAY_SIZE(m) }
#define ubus_connect(p) NULL
#define ubus_add_uloop(c) ((void)(c))
#define ubus_add_object(c, o) ((void)(c), (void)(o), 0)
#define ubus_free(c) ((void)(c))
#define ubus_send_reply(c, r, h) ((void)(c), (void)(r), (void)(h), 0)
