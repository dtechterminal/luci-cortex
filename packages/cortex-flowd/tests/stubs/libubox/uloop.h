/* Host test stub: minimal uloop types for compilation only */
#ifndef ULOOP_STUB_H
#define ULOOP_STUB_H

#define ULOOP_READ 0x01

struct uloop_fd {
	int fd;
	void (*cb)(struct uloop_fd *, unsigned int);
};

static inline int uloop_fd_add(struct uloop_fd *u, unsigned int flags)
	{ (void)u; (void)flags; return 0; }
static inline int uloop_fd_delete(struct uloop_fd *u)
	{ (void)u; return 0; }
struct uloop_timeout {
	bool pending;
	void (*cb)(struct uloop_timeout *);
};
static inline int uloop_timeout_set(struct uloop_timeout *t, int ms)
	{ (void)ms; t->pending = true; return 0; }

static inline int uloop_init(void)
	{ return 0; }
static inline void uloop_run(void) {}
static inline void uloop_done(void) {}
static inline void uloop_end(void) {}

#endif
