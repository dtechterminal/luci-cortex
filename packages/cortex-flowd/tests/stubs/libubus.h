/* Host test stub: minimal libubus types for compilation only */
#ifndef LIBUBUS_STUB_H
#define LIBUBUS_STUB_H

#include "libubox/blobmsg.h"

#define UBUS_STATUS_INVALID_ARGUMENT 6
#define ARRAY_SIZE(a) (sizeof(a) / sizeof((a)[0]))

struct ubus_context;
struct ubus_object;
struct ubus_object_type;
struct ubus_request_data;

struct ubus_method {
	const char *name;
	int (*handler)(struct ubus_context *, struct ubus_object *,
		       struct ubus_request_data *, const char *,
		       struct blob_attr *);
	const struct blobmsg_policy *policy;
	int n_policy;
};

struct ubus_object_type {
	const char *name;
	uint32_t id;
	const struct ubus_method *methods;
	int n_methods;
};

struct ubus_object {
	const char *name;
	struct ubus_object_type *type;
	const struct ubus_method *methods;
	int n_methods;
	void (*subscribe_cb)(struct ubus_context *, struct ubus_object *);
	bool has_subscribers;
};

#define UBUS_METHOD(n, h, p) { .name = n, .handler = h, .policy = p, .n_policy = ARRAY_SIZE(p) }
#define UBUS_METHOD_NOARG(n, h) { .name = n, .handler = h }
#define UBUS_OBJECT_TYPE(n, m) { .name = n, .methods = m, .n_methods = ARRAY_SIZE(m) }

static inline struct ubus_context *ubus_connect(const char *path)
	{ (void)path; return (struct ubus_context *)1; }
static inline void ubus_add_uloop(struct ubus_context *c)
	{ (void)c; }
static inline int ubus_add_object(struct ubus_context *c, struct ubus_object *o)
	{ (void)c; (void)o; return 0; }
static inline void ubus_free(struct ubus_context *c)
	{ (void)c; }
static inline int ubus_send_reply(struct ubus_context *c, struct ubus_request_data *r,
	struct blob_attr *a)
	{ (void)c; (void)r; (void)a; return 0; }
static inline int ubus_notify(struct ubus_context *c, struct ubus_object *o,
	const char *type, struct blob_attr *a, int timeout)
	{ (void)c; (void)o; (void)type; (void)a; (void)timeout; return 0; }

#endif
